import type { AnnotationFrame, CapturePlugin, OutputPlugin, StoragePlugin } from '@ua/core';
import { addItem, createSession } from '@ua/core';
import { createAiClipboardSom, createImageEditPrompt } from '@ua/plugins-builtin';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnnotatorTarget, CreateAnnotatorOptions } from './index.js';
import { annotate, createAnnotator } from './index.js';

let frames = 0;
const frame = (): AnnotationFrame => ({
  id: `frame-${++frames}`,
  surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600 },
  asset: { kind: 'url', url: 'https://a.example/x.png', reason: 'cors' },
  redactionMasks: [],
});
const capturing = () => ({
  id: 'cap',
  kind: 'capture' as const,
  supports: ['sdk' as const],
  canCapture: () => true,
  capture: vi.fn<CapturePlugin['capture']>(async () => ({ frame: frame() })),
  dispose: vi.fn(),
});
const layers = () => document.querySelectorAll('pinmark-annotator');
const notice = () => layers()[0]?.shadowRoot?.querySelector('.notice')?.textContent;
const pressEscape = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
/** What a page without types can pass. */
const untyped = (value: unknown) => value as AnnotatorTarget;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('createAnnotator without plugins', () => {
  it('needs no options across empty option shapes', async () => {
    for (const options of [undefined, {}, { outputs: {} }, { history: false }]) {
      const annotator = createAnnotator(options);
      expect(annotator.isActive(), JSON.stringify(options)).toBe(false);
      await annotator.destroy();
    }
  });

  it('rejects invalid targets without retry and falls back to console.error without onError', async () => {
    const cases: Array<[unknown, string]> = [
      [null, 'null'],
      ['#photo', 'string'],
      [document.createElement('div'), '<div>'],
    ];
    for (const [target, name] of cases) {
      const onError = vi.fn();
      const annotator = createAnnotator({ onError });
      await annotator.open(untyped(target));
      expect(onError.mock.calls[0]![0].message, name).toContain(`accepts this target: ${name}.`);
      expect(notice(), name).toContain('is not a picture that can be annotated');
      const buttons = [...layers()[0]!.shadowRoot!.querySelectorAll('button')];
      expect(buttons.find((b) => b.textContent === 'Try again')!.hidden, name).toBe(true);
      await annotator.destroy();
      document.body.replaceChildren();
    }

    const fallback = createAnnotator();
    await fallback.open(untyped(null));
    expect(console.error).toHaveBeenCalledTimes(1);
    await fallback.destroy();
  });

  it('treats an empty plugin list as a choice, not as missing', async () => {
    const onError = vi.fn();
    const annotator = createAnnotator({ plugins: [], onError });
    await annotator.open(new Image());
    expect(onError).toHaveBeenCalledTimes(1);
    expect(notice()).toContain('is not a picture');
    await annotator.destroy();
  });
});

describe('annotate', () => {
  it('resolves and disposes once the user leaves', async () => {
    const plugin = capturing();
    const onClose = vi.fn();
    const closed = annotate(new Image(), { plugins: [plugin], onClose });
    await vi.waitFor(() => expect(layers()).toHaveLength(1));
    pressEscape();
    await expect(closed).resolves.toBe('dismissed');
    expect(onClose).toHaveBeenCalledExactlyOnceWith('dismissed');
    expect(plugin.dispose).toHaveBeenCalledTimes(1);
    expect(layers()).toHaveLength(0);
  });

  it('joins a second call for the same image and starts over after closing', async () => {
    const image = new Image();
    const plugin = capturing();
    const first = annotate(image, { plugins: [plugin] });
    expect(annotate(image, { plugins: [plugin] })).toBe(first);
    await vi.waitFor(() => expect(layers()).toHaveLength(1));
    pressEscape();
    await first;
    const second = annotate(image, { plugins: [plugin] });
    await vi.waitFor(() => expect(plugin.capture).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(layers()).toHaveLength(1));
    pressEscape();
    await expect(second).resolves.toBe('dismissed');
  });

  it('handles wrong target dismissal and rejects unusable options cleanly', async () => {
    const wrong = annotate(untyped(null));
    await vi.waitFor(() => expect(notice()).toContain('is not a picture'));
    pressEscape();
    await expect(wrong).resolves.toBe('dismissed');
    expect(layers()).toHaveLength(0);

    const image = new Image();
    const twice = capturing();
    await expect(annotate(image, { plugins: [twice, twice] })).rejects.toThrow('already registered');
    const closed = annotate(image, { plugins: [capturing()] });
    await vi.waitFor(() => expect(layers()).toHaveLength(1));
    pressEscape();
    await expect(closed).resolves.toBe('dismissed');
  });
});

describe('the output behind Send', () => {
  const deliver = vi.fn(async () => undefined);
  const prompt: OutputPlugin = {
    id: 'image-edit-prompt',
    kind: 'output',
    label: 'Prompt',
    supports: ['sdk'],
    format: async (session, _o, { text }) => ({ kind: 'text', text: text.formatImageEditPrompt(session) }),
    deliver,
  };
  /** Brings one annotation, because Send stays off without any. */
  const withDraft: StoragePlugin = {
    id: 'mem',
    kind: 'storage',
    supports: ['sdk'],
    saveDraft: async () => undefined,
    loadDraft: async (scopeKey) =>
      addItem(createSession({ scopeKey, frame: frame() }), {
        shape: { kind: 'pin', pointPct: { x: 1, y: 2 } },
        comment: 'hi',
      }),
    clearDraft: async () => undefined,
    pushHistory: async () => undefined,
    listHistory: async () => [],
    purgeExpired: async () => 0,
  };
  const unreadable = () => Promise.reject(new DOMException('no pixels', 'SecurityError'));
  const compositor = { redact: unreadable, annotate: unreadable, crop: unreadable };

  it('routes Send across onSend, empty roles, explicit role override, and default output', async () => {
    const cases: Array<[string, Pick<CreateAnnotatorOptions, 'outputs'>, boolean, boolean]> = [
      ['onSend', {}, true, true],
      ['onSend with empty roles', { outputs: {} }, true, true],
      ['an explicit role over onSend', { outputs: { send: prompt.id } }, true, false],
      ['the usual default without onSend', {}, false, false],
    ];
    for (const [name, options, given, called] of cases) {
      deliver.mockClear();
      const onSend = vi.fn();
      const closed = annotate(new Image(), {
        plugins: [capturing(), prompt, withDraft],
        compositor,
        // The draft above belongs to no address.
        scopeKey: 'mine',
        ...(given && { onSend }),
        ...options,
      });
      await vi.waitFor(() => expect(layers()).toHaveLength(1));
      const root = layers()[0]!.shadowRoot!;
      const button = (text: string) =>
        [...root.querySelectorAll('button')].find((b) => b.textContent === text);
      root.querySelector('.media img')!.dispatchEvent(new Event('load'));
      button('Send')!.click();
      await vi.waitFor(() => expect(button('Send now')?.disabled).toBe(false));
      button('Send now')!.click();
      await expect(closed, name).resolves.toBe('sent');
      expect(onSend, name).toHaveBeenCalledTimes(called ? 1 : 0);
      expect(deliver, name).toHaveBeenCalledTimes(called ? 0 : 1);
      document.body.replaceChildren();
    }
  }, 10_000);

  /** Opens the layer with one annotation and no `onSend`, and returns its buttons by their text. */
  async function openWithout(options: CreateAnnotatorOptions) {
    const closed = annotate(new Image(), { scopeKey: 'mine', ...options });
    await vi.waitFor(() => expect(layers()).toHaveLength(1));
    const root = layers()[0]!.shadowRoot!;
    root.querySelector('.media img')!.dispatchEvent(new Event('load'));
    const button = (text: string) =>
      [...root.querySelectorAll('button')].find((b) => b.textContent === text);
    return { closed, button };
  }

  it('is the numbered image and its text without onSend, not the editing prompt', async () => {
    deliver.mockClear();
    const numbered = vi.fn(async () => undefined);
    const som: OutputPlugin = { ...prompt, id: 'ai-clipboard-som', deliver: numbered };
    const { closed, button } = await openWithout({
      plugins: [capturing(), prompt, som, withDraft],
      compositor,
    });
    button('Send')!.click();
    await vi.waitFor(() => expect(button('Send now')?.disabled).toBe(false));
    button('Send now')!.click();
    await expect(closed).resolves.toBe('sent');
    expect(numbered).toHaveBeenCalledTimes(1);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('lets a JPEG be copied as a picture after the text', async () => {
    const jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1])], {
      type: 'image/jpeg',
    });
    const photo = {
      ...capturing(),
      capture: async () => ({
        frame: {
          ...frame(),
          asset: { kind: 'blob' as const, blob: jpeg, mime: 'image/jpeg', source: 'original-media' as const },
        },
      }),
    };
    const drawn = async () => new Blob(['numbered'], { type: 'image/png' });
    const clipboard = { writeText: vi.fn(async () => undefined), writePng: vi.fn(async () => undefined) };
    const { closed, button } = await openWithout({
      plugins: [
        photo,
        createImageEditPrompt({ clipboard, pixels: { resolve: async (asset) => asset } }),
        createAiClipboardSom({ clipboard }),
        withDraft,
      ],
      compositor: { redact: drawn, annotate: drawn, crop: drawn },
    });
    button('Copy for AI')!.click();
    await vi.waitFor(() => expect(button('Copy')?.disabled).toBe(false));
    button('Copy')!.click();
    await vi.waitFor(() => expect(clipboard.writeText).toHaveBeenCalledTimes(1));
    // The clipboard takes PNG alone: the original JPEG could only be downloaded.
    await vi.waitFor(() => expect(button('Copy image')).toBeDefined());
    pressEscape();
    pressEscape();
    button('Discard')?.click();
    await closed;
  });
});
