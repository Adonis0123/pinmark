import type { AnnotationFrame, AnnotationSession, CapturePlugin, OutputPlugin, StoragePlugin } from '@ua/core';
import { addItem, addRedactionMask, createSession } from '@ua/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Annotator, CustomAnnotatorOptions } from './custom.js';
import { createAnnotator, findContainer } from './custom.js';

let frames = 0;
const makeFrame = (naturalW = 800): AnnotationFrame => ({
  id: `frame-${++frames}`,
  surface: { kind: 'media', mediaType: 'image', naturalW, naturalH: 600, srcUrl: 'https://a.example/x.png' },
  asset: { kind: 'url', url: 'https://a.example/x.png', reason: 'cors' },
  redactionMasks: [],
});

function capture(run: CapturePlugin['capture'] = async () => ({ frame: makeFrame() })) {
  return {
    id: 'cap',
    kind: 'capture',
    supports: ['sdk'],
    canCapture: () => true,
    capture: vi.fn(run),
    dispose: vi.fn(),
  } satisfies CapturePlugin;
}

const output: OutputPlugin = {
  id: 'out',
  kind: 'output',
  label: 'Out',
  supports: ['sdk'],
  format: async () => ({ kind: 'text', text: '' }),
  deliver: async () => undefined,
};

const storage = (draft: AnnotationSession | null): StoragePlugin => ({
  id: 'mem',
  kind: 'storage',
  supports: ['sdk'],
  saveDraft: async () => undefined,
  loadDraft: async () => draft,
  clearDraft: async () => undefined,
  pushHistory: async () => undefined,
  listHistory: async () => [],
  purgeExpired: async () => 0,
});

let annotator: Annotator<void>;
const create = (options: Partial<CustomAnnotatorOptions> = {}) =>
  (annotator = createAnnotator({ plugins: [capture(), output], ...options }));
const layers = () => document.querySelectorAll('pinmark-annotator');
const layerRoot = () => layers()[0]!.shadowRoot!;

afterEach(async () => {
  await annotator?.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('createAnnotator', () => {
  it('opens once, reports activity, closes and opens again', async () => {
    const onActiveChange = vi.fn();
    const { open, close, isActive } = create({ onActiveChange });
    await Promise.all([open(), open()]);
    expect(layers()).toHaveLength(1);
    expect(isActive()).toBe(true);
    close();
    close();
    expect(layers()).toHaveLength(0);
    expect(isActive()).toBe(false);
    await open();
    expect(onActiveChange.mock.calls).toEqual([[true], [false], [true]]);
  });

  it('reports the reason when the user leaves', async () => {
    const onClose = vi.fn();
    const { open, isActive } = create({ onClose });
    await open();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledExactlyOnceWith('dismissed'));
    expect(isActive()).toBe(false);
  });

  it('shows progress for a slow capture and mounts nothing after closing', async () => {
    vi.useFakeTimers();
    let release = (_: { frame: AnnotationFrame }) => {};
    const slow = capture(() => new Promise((resolve) => (release = resolve)));
    const { open, close } = create({ plugins: [slow] });
    const opened = open();
    await vi.advanceTimersByTimeAsync(149);
    expect(layers()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(layerRoot().querySelector('.hint')!.textContent).toBe('Loading image…');
    close();
    release({ frame: makeFrame() });
    await opened;
    expect(slow.capture.mock.calls[0]![1].aborted).toBe(true);
    expect(layers()).toHaveLength(0);
  });

  it('offers a retry when capturing fails', async () => {
    const onError = vi.fn();
    const flaky = capture();
    flaky.capture.mockRejectedValueOnce(new Error('no image'));
    const { open, isActive } = create({ plugins: [flaky], onError });
    await open();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(layerRoot().querySelector('.notice')!.textContent).toContain('could not be opened');
    [...layerRoot().querySelectorAll('button')].find((b) => b.textContent === 'Try again')!.click();
    await vi.waitFor(() => expect(layerRoot().querySelector('.surface')).not.toBeNull());
    expect(layers()).toHaveLength(1);
    expect(isActive()).toBe(true);
  });

  it('puts a stored draft onto the fresh frame', async () => {
    const old = makeFrame();
    let draft = createSession({ scopeKey: 'k', frame: old });
    draft = addItem(draft, { shape: { kind: 'pin', pointPct: { x: 1, y: 2 } }, comment: 'kept' });
    draft = addRedactionMask(draft, old.id, { x: 0, y: 0, w: 5, h: 5 });
    const onSessionChange = vi.fn();
    const { open } = create({ plugins: [capture(), output, storage(draft)], onSessionChange });
    await open();
    expect(layerRoot().querySelectorAll('.pin')).toHaveLength(1);
    expect(layerRoot().querySelectorAll('.mask')).toHaveLength(1);
    layerRoot().querySelector('.media img')!.dispatchEvent(new Event('load'));
    layerRoot().querySelector<HTMLButtonElement>('[aria-label="Black out an area"]')!.click();
    layerRoot().querySelector<HTMLButtonElement>('.mask button')!.click();
    const session: AnnotationSession = onSessionChange.mock.calls[0]![0];
    expect(session.frames[0]!.id).not.toBe(old.id);
    expect(session.items[0]!.frameId).toBe(session.frames[0]!.id);
  });

  it('ignores a draft of an image that changed its size', async () => {
    let draft = createSession({ scopeKey: 'k', frame: makeFrame(10) });
    draft = addItem(draft, { shape: { kind: 'pin', pointPct: { x: 1, y: 2 } }, comment: 'old' });
    await create({ plugins: [capture(), output, storage(draft)] }).open();
    expect(layerRoot().querySelectorAll('.pin')).toHaveLength(0);
  });

  it('disposes the plugins and refuses to open after destroy', async () => {
    const plugin = capture();
    const { open, destroy } = create({ plugins: [plugin] });
    await open();
    await destroy();
    expect(layers()).toHaveLength(0);
    expect(plugin.dispose).toHaveBeenCalledTimes(1);
    await expect(open()).rejects.toThrow('destroyed');
  });
});

describe('findContainer', () => {
  it('uses the focus trap around the target, else the body', () => {
    document.elementFromPoint = () => null;
    document.body.innerHTML = '<div role="dialog"><p id="in"></p></div><p id="out"></p>';
    expect(findContainer(document.querySelector('#in')!)).toBe(document.querySelector('[role=dialog]'));
    expect(findContainer(document.querySelector('#out')!)).toBe(document.body);
    expect(findContainer()).toBe(document.body);
  });
});

describe('language', () => {
  const hint = () => layerRoot().querySelector('.hint')!.textContent;

  it('is the one that the host asks for, whatever the browser prefers', async () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN');
    await create({ language: 'en' }).open();
    expect(layerRoot().querySelector('[aria-label="Export"]')).not.toBeNull();
    await annotator.destroy();
    await create().open();
    expect(layerRoot().querySelector('[aria-label="导出"]')).not.toBeNull();
  });

  it('covers a picture that could not be opened', async () => {
    const broken = capture(async () => {
      throw new Error('no');
    });
    await create({ plugins: [broken, output], language: 'zh', onError: () => {} }).open();
    expect(hint()).toBe('图片无法显示');
    expect(layerRoot().querySelector('.notice')!.textContent).toBe('这张图无法打开，不能标注。请重试或关闭。');
  });
});
