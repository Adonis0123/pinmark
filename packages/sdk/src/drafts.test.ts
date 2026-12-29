import type { AnnotationFrame, AnnotationSession, StoragePlugin } from '@ua/core';
import { addItem, createSession } from '@ua/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addPin, button, layers, root } from '../test/layer.js';
import type { AnnotatorTarget, CreateAnnotatorOptions } from './index.js';
import { annotate, createAnnotator } from './index.js';

/** What the built-in setup would provide. The real one needs IndexedDB and a decoded image. */
let plugins: CreateAnnotatorOptions['plugins'] & object;
vi.mock('@ua/plugins-builtin', () => ({
  PLUGIN_CATALOG: [],
  createBrowserSetup: () => ({ skipped: [], plugins, compositor: undefined, environment: () => undefined }),
}));

type Media = Partial<Extract<AnnotationFrame['surface'], { kind: 'media' }>>;
let frames = 0;
const frame = (media: Media = {}): AnnotationFrame => ({
  id: `frame-${++frames}`,
  surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600, ...media },
  asset: { kind: 'url', url: 'https://a.example/x.png', reason: 'cors' },
  redactionMasks: [],
});

/** Keeps drafts by key like the real stores and starts with a mark for every key in `marked`. */
function store(marked: (scopeKey: string) => boolean = () => false) {
  const drafts = new Map<string, AnnotationSession>();
  const keys: string[] = [];
  return {
    keys,
    drafts,
    plugin: {
      id: 'store',
      kind: 'storage',
      supports: ['sdk'],
      saveDraft: async (session) => void drafts.set(session.scopeKey, session),
      loadDraft: async (scopeKey) => {
        keys.push(scopeKey);
        if (!marked(scopeKey)) return drafts.get(scopeKey) ?? null;
        return addItem(createSession({ scopeKey, frame: frame() }), {
          shape: { kind: 'pin', pointPct: { x: 1, y: 2 } },
          comment: 'hi',
        });
      },
      clearDraft: async (scopeKey) => void drafts.delete(scopeKey),
      pushHistory: async () => undefined,
      listHistory: async () => [],
      purgeExpired: vi.fn(async () => 0),
    } satisfies StoragePlugin,
  };
}
const capturing = (media: Media) => ({
  id: 'cap',
  kind: 'capture' as const,
  supports: ['sdk' as const],
  canCapture: () => true,
  capture: async () => ({ frame: frame(media) }),
});

const pressEscape = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
const discard = () => button('Discard')!;

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('the default key of a draft', () => {
  async function keyOf(srcUrl: string): Promise<string> {
    const { keys, plugin } = store();
    const annotator = createAnnotator({ plugins: [capturing({ srcUrl }), plugin] });
    await annotator.open(new Image());
    await annotator.destroy();
    return keys[0]!;
  }

  it('tells images apart that differ in the query or fragment only', async () => {
    const urls = ['', '?id=A', '?id=B', '?id=A&token=s3cret', '#A', '#B'].map(
      (end) => `https://a.example/media${end}`,
    );
    const keys: string[] = [];
    for (const url of urls) keys.push(await keyOf(url));
    expect(new Set(keys).size).toBe(urls.length);
    expect(await keyOf(urls[1]!)).toBe(keys[1]);
    expect(keys.join()).not.toMatch(/s3cret|id=/);
  });

  it('never reuses a key when a query cannot be digested', async () => {
    vi.stubGlobal('crypto', {});
    const url = 'https://a.example/media?token=s3cret';
    const keys = [await keyOf(url), await keyOf(url)];
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys.join()).not.toContain('s3cret');
  });

  it('does not put marks of one moment of a video onto another', async () => {
    const { plugin } = store(() => true);
    const media: Media = { mediaType: 'video', srcUrl: 'https://a.example/v.mp4', mediaTimeSec: 9 };
    const annotator = createAnnotator({ plugins: [capturing(media), plugin], scopeKey: 'mine' });
    await annotator.open(new Image());
    expect(root().querySelectorAll('.pin')).toHaveLength(0);
    await annotator.destroy();
  });
});

describe('leaving with unsent annotations', () => {
  const linked: Media = { srcUrl: 'https://a.example/x.png' };
  const signed: Media = { srcUrl: 'https://a.example/x.png?id=A' };
  const canvas: Media = { mediaType: 'canvas' };

  async function asks(run: () => unknown): Promise<boolean> {
    const done = run();
    await vi.waitFor(() => expect(layers()[0]?.shadowRoot?.querySelector('.surface')).toBeTruthy());
    addPin();
    pressEscape();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const asked = layers().length > 0 && !discard().hidden;
    if (asked) discard().click();
    await vi.waitFor(() => expect(layers()).toHaveLength(0));
    await Promise.resolve(done);
    return asked;
  }

  it('annotate confirms close based on history, media identity, custom plugins, and explicit overrides', async () => {
    const cases: Array<[string, Media, CreateAnnotatorOptions, boolean]> = [
      ['nothing is kept', linked, {}, true],
      ['the image has an address', linked, { history: true }, false],
      ['the address has a query', signed, { history: true }, false],
      ['a canvas or file has no address', canvas, { history: true }, true],
      ['a video rarely stops at the same moment', { ...linked, mediaType: 'video' }, { history: true }, true],
      ['the host names the canvas', canvas, { history: true, scopeKey: 'mine' }, false],
      ['the host decides', canvas, { confirmClose: false }, false],
      ['the host decides against history', linked, { history: true, confirmClose: true }, true],
    ];
    for (const [name, media, options, expected] of cases) {
      plugins = [capturing(media), store().plugin];
      expect(await asks(() => annotate(new Image(), options)), name).toBe(expected);
    }

    const own = [capturing(linked), store().plugin];
    expect(await asks(() => annotate(new Image(), { plugins: own, history: true })), 'host plugins').toBe(true);
  });

  it('a reused annotator confirms close only when media has no restorable address', async () => {
    const cases: Array<[string, Media, boolean]> = [
      ['an address', linked, false],
      ['no address', canvas, true],
    ];
    for (const [name, media, expected] of cases) {
      plugins = [capturing(media), store().plugin];
      const annotator = createAnnotator();
      expect(await asks(() => annotator.open(new Image())), name).toBe(expected);
      await annotator.destroy();
    }
  });
});

describe('closing while a slow storage still writes', () => {
  const linked: Media = { srcUrl: 'https://a.example/x.png' };
  function slowStore() {
    const { plugin, drafts } = store();
    const saveDraft: StoragePlugin['saveDraft'] = async (session, signal) => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      signal.throwIfAborted();
      drafts.set(session.scopeKey, session);
    };
    const dispose = vi.fn(() => expect(drafts.size).toBe(1));
    return { drafts, dispose, plugin: { ...plugin, saveDraft, dispose } };
  }

  it('destroy waits for the write before it takes the plugins down', async () => {
    const { plugin, drafts, dispose } = slowStore();
    const annotator = createAnnotator({ plugins: [capturing(linked), plugin] });
    await annotator.open(new Image());
    addPin();
    const done = annotator.destroy();
    expect(layers()).toHaveLength(0);
    await done;
    expect(drafts.size).toBe(1);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('opening again right after close brings the annotation back', async () => {
    const { plugin } = slowStore();
    const annotator = createAnnotator({ plugins: [capturing(linked), plugin] });
    await annotator.open(new Image());
    addPin();
    annotator.close();
    await annotator.open(new Image());
    expect(root().querySelectorAll('.pin')).toHaveLength(1);
    await annotator.destroy();
  });
});

describe('leaving without any storage plugin', () => {
  it('asks, although the image has an address', async () => {
    const media: Media = { srcUrl: 'https://a.example/x.png' };
    const annotator = createAnnotator({ plugins: [capturing(media)] });
    await annotator.open(new Image());
    addPin();
    pressEscape();
    await vi.waitFor(() => expect(discard().hidden).toBe(false));
    await annotator.destroy();
  });
});

describe('expired records', () => {
  it('are purged on every opening and do not block annotating when purge fails', async () => {
    const { plugin } = store();
    const annotator = createAnnotator({ plugins: [capturing({}), plugin] });
    expect(plugin.purgeExpired).not.toHaveBeenCalled();
    await annotator.open(new Image());
    annotator.close();
    await annotator.open(new Image());
    expect(plugin.purgeExpired).toHaveBeenCalledTimes(2);
    await annotator.destroy();

    const failing = store().plugin;
    failing.purgeExpired.mockRejectedValue(new Error('disk'));
    const onWarning = vi.fn();
    const resilient = createAnnotator({ plugins: [capturing({}), failing], onWarning });
    await resilient.open(new Image());
    expect(root().querySelector('.surface')).not.toBeNull();
    await vi.waitFor(() => expect(onWarning).toHaveBeenCalledTimes(1));
    await resilient.destroy();
  });
});

describe('a target that wraps an element', () => {
  const blob = new Blob(['x'], { type: 'image/png' });

  it('opens once, inside the dialog and inline', async () => {
    document.elementFromPoint = () => null;
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const element = dialog.appendChild(new Image());
    document.body.append(dialog);
    const capture = vi.fn(async (_target: unknown) => ({ frame: frame() }));
    const options = { plugins: [{ ...capturing({}), capture }], layout: 'inline' as const };
    const target: AnnotatorTarget = { element, blob };
    const first = annotate(target, options);
    expect(annotate({ element, blob }, options)).toBe(first);
    expect(annotate(element, options)).toBe(first);
    await vi.waitFor(() => expect(layers()).toHaveLength(1));
    expect(layers()[0]!.parentElement).toBe(dialog);
    expect(root().querySelector('.media img')).toBeNull();
    expect(capture.mock.calls.map(([given]) => given)).toEqual([target]);
    expect(capture.mock.calls[0]![0]).toBe(target);
    pressEscape();
    await first;
  });
});

describe('the example of the README for own plugins', () => {
  it('sends through an output with any id across named, omitted, or mistyped outputs role', async () => {
    const cases: Array<[string, Pick<CreateAnnotatorOptions, 'outputs'>]> = [
      ['named in the options', { outputs: { send: 'my-output' } }],
      ['the only one', {}],
      ['another one is named by mistake', { outputs: { send: 'my-ouput' } }],
    ];
    for (const [name, roles] of cases) {
      const deliver = vi.fn(async () => undefined);
      const output = {
        id: 'my-output',
        kind: 'output' as const,
        label: 'Mine',
        supports: ['sdk' as const],
        format: async () => ({ kind: 'text' as const, text: 'mine' }),
        deliver,
      };
      const annotator = createAnnotator({
        plugins: [capturing({}), output, store().plugin],
        ...roles,
      });
      await annotator.open(new Image());
      addPin();
      button('Send')!.click();
      await vi.waitFor(() => expect(button('Send now')?.disabled).toBe(false));
      button('Send now')!.click();
      await vi.waitFor(() => expect(deliver, name).toHaveBeenCalledTimes(1));
      await annotator.destroy();
    }
  });
});
