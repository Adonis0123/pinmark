import type {
  AnnotationFrame,
  AnnotationSession,
  AnnotatorPlugin,
  EnvContext,
  ImageCompositor,
  OutputPayload,
  OutputPlugin,
  PluginHost,
  StoragePlugin,
} from '@ua/core';
import { createPluginHost } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnnotatorHandle, MountAnnotatorOptions } from './index.js';
import { mountAnnotator, mountAnnotatorStatus } from './index.js';

// 1024 x 768 viewport, 800 x 600 image: the image fills the stage height and leaves empty
// strips left and right.
const MEDIA = { x: 32 + (960 - 640 * (800 / 600)) / 2, y: 32, w: 640 * (800 / 600), h: 640 };
const at = (x: number, y: number) => ({
  clientX: MEDIA.x + (MEDIA.w * x) / 100,
  clientY: MEDIA.y + (MEDIA.h * y) / 100,
});

const png = () => new Blob(['png'], { type: 'image/png' });
const ENV: EnvContext = {
  browser: { name: 'Chrome', version: '1' },
  os: { name: 'macOS', platform: 'mac' },
  language: 'en',
  timeZone: 'UTC',
  viewport: { w: 1, h: 1 },
  screen: { w: 1, h: 1 },
  dpr: 1,
  url: 'https://example.com/',
  title: 't',
};

function makeFrame(overrides: Partial<AnnotationFrame> = {}): AnnotationFrame {
  return {
    id: 'frame-1',
    surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600 },
    asset: { kind: 'blob', blob: png(), mime: 'image/png', source: 'original-media' },
    redactionMasks: [],
    ...overrides,
  };
}

const deliver = vi.fn(async (_payload: OutputPayload) => undefined);
const formatted = vi.fn((_session: Readonly<AnnotationSession>) => undefined);

function outputs(): OutputPlugin[] {
  const base = { kind: 'output', supports: ['sdk'], deliver } as const;
  return [
    {
      ...base,
      supports: ['sdk'],
      id: 'image-edit-prompt',
      label: 'Prompt',
      format: async (session, _o, { text, images }) => ({
        kind: 'bundle',
        text: text.formatImageEditPrompt(session),
        cleanAsset: await images.outputAsset(),
      }),
    },
    {
      ...base,
      supports: ['sdk'],
      id: 'ai-clipboard-som',
      label: 'Markdown',
      format: async (session, _o, { text, images }) => ({
        kind: 'bundle',
        text: text.formatAnnotatedMarkdown(session),
        annotatedPng: await images.annotated(),
      }),
    },
    {
      ...base,
      supports: ['sdk'],
      id: 'screenshot-export',
      label: 'Screenshot',
      format: async (session, _o, { images }) => {
        formatted(session);
        const blob = await images.crop({ x: 0, y: 0, w: 100, h: 100 });
        return {
          kind: 'image',
          image: { kind: 'blob', blob, mime: 'image/png', source: 'original-media' },
          filename: 'shot.png',
        };
      },
    },
  ];
}

const compositor: ImageCompositor = {
  redact: async () => png(),
  annotate: async () => png(),
  crop: async ({ asset }) => {
    if (asset.kind === 'url') {
      throw Object.assign(new Error('no pixels'), { code: 'IMAGE_UNREADABLE', reason: asset.reason });
    }
    return png();
  },
};

function storage(saveDraft: StoragePlugin['saveDraft'] = async () => undefined) {
  return {
    id: 'memory-only',
    kind: 'storage',
    supports: ['sdk'],
    saveDraft: vi.fn(saveDraft),
    loadDraft: async () => null,
    clearDraft: vi.fn(async () => undefined),
    pushHistory: vi.fn(async () => undefined),
    listHistory: async () => [],
    purgeExpired: async () => 0,
  } satisfies StoragePlugin;
}

const flush = async () => {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
};

let handle: AnnotatorHandle | null = null;
let host: PluginHost;

async function mount(
  options: Partial<MountAnnotatorOptions> = {},
  plugins: AnnotatorPlugin[] = [],
): Promise<ShadowRoot> {
  host = createPluginHost({ host: 'sdk', plugins: [...outputs(), ...plugins], compositor });
  await host.setup();
  handle = mountAnnotator(document.body, {
    host: 'sdk',
    language: 'en',
    frame: makeFrame(),
    pluginHost: host,
    ...options,
  });
  const root = document.querySelector('pinmark-annotator')!.shadowRoot!;
  root.querySelector('.media img')?.dispatchEvent(new Event('load'));
  return root;
}

const $ = <T extends HTMLElement = HTMLElement>(root: ShadowRoot, selector: string) =>
  root.querySelector<T>(selector);
const byText = (root: ShadowRoot, text: string) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent === text)!;
const byLabel = (root: ShadowRoot, label: string) => $<HTMLButtonElement>(root, `[aria-label="${label}"]`)!;
const notice = (root: ShadowRoot) => $(root, '.notice')?.textContent ?? null;

type Client = { clientX: number; clientY: number };
function pointer(root: ShadowRoot, type: string, point: Client): void {
  $(root, '.surface')!.dispatchEvent(
    new PointerEvent(type, { ...point, button: 0, isPrimary: true, pointerId: 1, bubbles: true, composed: true }),
  );
}
function press(root: ShadowRoot, from: Client, to: Client = from): void {
  pointer(root, 'pointerdown', from);
  if (to !== from) pointer(root, 'pointermove', to);
  pointer(root, 'pointerup', to);
}
function key(target: EventTarget, name: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: name,
    bubbles: true,
    composed: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}
/** Not the one that is fading out. */
const field = (root: ShadowRoot) =>
  $<HTMLTextAreaElement>(root, '.composer:not([inert]) textarea');
function type(root: ShadowRoot, text: string): HTMLTextAreaElement {
  const input = field(root)!;
  input.value = text;
  input.dispatchEvent(new Event('input'));
  return input;
}
function annotate(root: ShadowRoot, comment: string, x = 50, y = 50): void {
  press(root, at(x, y));
  key(type(root, comment), 'Enter');
}

function choose(root: ShadowRoot, label: string): void {
  byLabel(root, 'Export').click();
  byText(root, label).click();
}

const write = vi.fn((_items: ClipboardItem[]) => Promise.resolve());
class FakeClipboardItem {
  constructor(readonly data: Record<string, Promise<Blob>>) {}
}
const written = (type: string) =>
  (write.mock.calls[0]![0][0] as unknown as FakeClipboardItem).data[type]!;

beforeEach(() => {
  write.mockReset().mockImplementation(() => Promise.resolve());
  deliver.mockReset().mockImplementation(async () => undefined);
  formatted.mockReset();
  vi.stubGlobal('ClipboardItem', FakeClipboardItem);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } });
});
afterEach(async () => {
  handle?.destroy();
  handle = null;
  await host.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('placing annotations', () => {
  it('keeps the exact fractional pointer position', async () => {
    const root = await mount();
    press(root, at(83, 84.9));
    key(type(root, '换个被子'), 'Enter');
    const [item] = handle!.getSession().items;
    expect(item!.comment).toBe('换个被子');
    expect(item!.shape).toEqual({
      kind: 'pin',
      pointPct: { x: expect.closeTo(83, 9), y: expect.closeTo(84.9, 9) },
    });
    expect($(root, '.pin .bubble')!.textContent).toBe('1');
  });

  it('ignores the empty strips beside the image', async () => {
    const root = await mount();
    press(root, { clientX: MEDIA.x - 5, clientY: 300 });
    expect(field(root)).toBeNull();
    expect(root.querySelectorAll('.pin')).toHaveLength(0);
  });

  it('makes a pin below the drag threshold and a clamped box above it', async () => {
    const root = await mount();
    const start = at(50, 50);
    press(root, start, { clientX: start.clientX + 3, clientY: start.clientY });
    expect(root.querySelectorAll('.box')).toHaveLength(0);
    expect(root.querySelectorAll('.pin')).toHaveLength(1);

    press(root, start, { clientX: 5000, clientY: 5000 });
    key(type(root, 'corner'), 'Enter');
    expect(handle!.getSession().items[0]!.shape).toEqual({
      kind: 'box',
      bboxPct: {
        x: expect.closeTo(50, 9),
        y: expect.closeTo(50, 9),
        w: expect.closeTo(50, 9),
        h: expect.closeTo(50, 9),
      },
    });
  });

  it('drops an empty new pin and keeps typed text when the user clicks elsewhere', async () => {
    const root = await mount();
    press(root, at(10, 10));
    press(root, at(20, 20));
    type(root, 'kept');
    press(root, at(30, 30));
    expect(handle!.getSession().items.map((item) => item.comment)).toEqual(['kept']);
    expect(root.querySelectorAll('.pin')).toHaveLength(2);
  });

  it('edits and deletes an existing annotation', async () => {
    const root = await mount();
    annotate(root, 'first');
    $(root, '.pin')!.click();
    expect(field(root)!.value).toBe('first');
    key(type(root, 'second'), 'Enter');
    expect(handle!.getSession().items[0]!.comment).toBe('second');
    $(root, '.pin')!.click();
    byLabel(root, 'Delete annotation').click();
    expect(handle!.getSession().items).toEqual([]);
    expect($(root, '.hint')!.textContent).toBe('Click or drag to annotate');
  });

  it('does not accept points before the image is loaded', async () => {
    const root = await mount();
    handle!.destroy();
    handle = mountAnnotator(document.body, { language: 'en', host: 'sdk', frame: makeFrame(), pluginHost: host });
    const fresh = document.querySelector('pinmark-annotator')!.shadowRoot!;
    expect(fresh).not.toBe(root);
    press(fresh, at(50, 50));
    expect(field(fresh)).toBeNull();
    expect($(fresh, '.hint')!.textContent).toBe('Loading image…');
    $(fresh, '.media img')!.dispatchEvent(new Event('error'));
    expect(notice(fresh)).toContain('could not be loaded');
  });
});

describe('comment field', () => {
  it('leaves Enter to the input method while composing', async () => {
    const root = await mount();
    press(root, at(50, 50));
    const input = type(root, 'ni');
    input.dispatchEvent(new CompositionEvent('compositionstart'));
    key(input, 'Enter');
    input.dispatchEvent(new CompositionEvent('compositionend'));
    key(input, 'Enter', { isComposing: true });
    key(input, 'Enter', { keyCode: 229 } as KeyboardEventInit);
    // Safari sends `compositionend` first, in the same task, and other systems report no key at all.
    key(input, 'Enter');
    key(input, 'Process');
    expect(handle!.getSession().items).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve));
    key(input, 'Enter');
    expect(handle!.getSession().items).toHaveLength(1);
  });

  it('keeps Escape for the input method while composing', async () => {
    const root = await mount();
    press(root, at(50, 50));
    expect(key(field(root)!, 'Escape', { isComposing: true }).defaultPrevented).toBe(false);
    expect(field(root)).not.toBeNull();
  });

  it('starts a new line on Shift+Enter and does not save blank text', async () => {
    const root = await mount();
    press(root, at(50, 50));
    expect(key(type(root, 'a'), 'Enter', { shiftKey: true }).defaultPrevented).toBe(false);
    key(type(root, '   '), 'Enter');
    expect(handle!.getSession().items).toHaveLength(0);
    expect(byLabel(root, 'Save annotation').disabled).toBe(true);
  });
});

describe('leaving a note', () => {
  const comments = () => handle!.getSession().items.map(({ comment }) => comment);
  const undo = (root: ShadowRoot) => key(root.activeElement!, 'z', { metaKey: true });

  it('offers the text back when Escape drops a change, and drops an unchanged one silently', async () => {
    const root = await mount();
    press(root, at(50, 50));
    type(root, 'long thought');
    key(field(root)!, 'Escape');
    expect(field(root)).toBeNull();
    expect(comments()).toEqual([]);
    expect(notice(root)).toBe('Note discardedUndo');
    byText(root, 'Undo').click();
    expect(field(root)!.value).toBe('long thought');
    expect(notice(root)).toBeNull();
    key(field(root)!, 'Escape');
    undo(root);
    expect(field(root)!.value).toBe('long thought');
    key(field(root)!, 'Enter');
    expect(comments()).toEqual(['long thought']);

    $(root, '.pin')!.click();
    key(field(root)!, 'Escape');
    expect(notice(root)).toBeNull();
    expect(root.activeElement).toBe($(root, '.pin'));
  });

  it('closes no more than the offer with the next Escape, and ends it with the next change', async () => {
    const onClose = vi.fn();
    const root = await mount({ onClose });
    annotate(root, 'first', 20, 20);
    press(root, at(50, 50));
    type(root, 'dropped');
    key(field(root)!, 'Escape');
    key(root.activeElement!, 'Escape');
    expect(notice(root)).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    press(root, at(50, 50));
    type(root, 'dropped too');
    key(field(root)!, 'Escape');
    key($(root, '.pin')!, 'Delete');
    expect(notice(root)).toBeNull();
    undo(root);
    expect(field(root)).toBeNull();
    expect(comments()).toEqual(['first']);
  });

  it('does not save an existing note without content', async () => {
    const root = await mount();
    annotate(root, 'kept');
    $(root, '.pin')!.click();
    key(type(root, ''), 'Enter');
    expect(field(root)).toBeNull();
    expect(comments()).toEqual(['kept']);
    expect(notice(root)).toContain('restored');
    press(root, at(20, 20));
    expect(notice(root)).toBeNull();
  });

  it('keeps a note open that is too long, whatever the user does next', async () => {
    const root = await mount();
    press(root, at(50, 50));
    type(root, 'x'.repeat(4001));
    press(root, at(20, 20));
    byLabel(root, 'Black out an area').click();
    byLabel(root, 'Close annotator').click();
    expect(field(root)!.value).toHaveLength(4001);
    expect($(root, '.composer-status')!.textContent).toContain('Too long by 1 ');
    type(root, 'x'.repeat(4000));
    press(root, at(20, 20));
    expect(comments()[0]).toHaveLength(4000);
  });

  it('saves on a click beside the picture, but not when text is selected across the edge', async () => {
    const root = await mount();
    press(root, at(50, 50));
    type(root, 'text');
    const pointer = (target: Element, name: string) =>
      target.dispatchEvent(new MouseEvent(name, { bubbles: true, composed: true }));
    pointer(field(root)!, 'pointerdown');
    pointer($(root, '.backdrop')!, 'click');
    expect(field(root)).not.toBeNull();
    pointer($(root, '.backdrop')!, 'pointerdown');
    pointer($(root, '.backdrop')!, 'click');
    expect(field(root)).toBeNull();
    expect(comments()).toEqual(['text']);
    expect(root.querySelectorAll('.pin')).toHaveLength(1);
  });

  it('shows the old note until the next one takes its place, or a box is drawn', async () => {
    const root = await mount();
    const boxes = () => [...root.querySelectorAll('.composer')].map((el) => el.hasAttribute('inert'));
    press(root, at(50, 50));
    type(root, 'one');
    pointer(root, 'pointerdown', at(20, 20));
    expect(comments()).toEqual(['one']);
    expect(boxes()).toEqual([true]);
    pointer(root, 'pointerup', at(20, 20));
    expect(boxes()).toEqual([false]);
    type(root, 'two');
    pointer(root, 'pointerdown', at(60, 60));
    pointer(root, 'pointermove', at(80, 80));
    expect(comments()).toEqual(['one', 'two']);
    expect(boxes()).toEqual([]);
    pointer(root, 'pointerup', at(80, 80));
    expect(boxes()).toEqual([false]);
  });

  it('works without a pointer: Enter on the picture places a pin', async () => {
    const root = await mount();
    expect(root.activeElement).toBe($(root, '.surface'));
    for (const text of ['one', 'two']) {
      $(root, '.surface')!.focus();
      key(root.activeElement!, 'Enter');
      key(type(root, text), 'Enter');
    }
    const shapes = handle!.getSession().items.map(({ shape }) => shape);
    expect(comments()).toEqual(['one', 'two']);
    expect(shapes[0]).toEqual({ kind: 'pin', pointPct: { x: 50, y: 50 } });
    expect(shapes[1]).toEqual({ kind: 'pin', pointPct: { x: 55, y: 50 } });
  });

  it('speaks the language of the browser', async () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-TW');
    const root = await mount({ language: 'auto' });
    press(root, at(50, 50));
    expect(field(root)!.placeholder).toBe('添加备注');
    expect($(root, '.composer-submit')!.title).toBe('保存标注');
  });
});

describe('leaving', () => {
  it('closes one layer per Escape', async () => {
    const onClose = vi.fn();
    const root = await mount({ onClose }, [storage()]);
    annotate(root, 'one');

    byText(root, 'Send').click();
    expect($(root, '.preview')).not.toBeNull();
    key(window, 'Escape');
    expect($(root, '.preview')).toBeNull();

    byLabel(root, 'Export').click();
    expect($(root, '.menu')).not.toBeNull();
    key(window, 'Escape');
    expect($(root, '.menu')).toBeNull();

    byLabel(root, 'Black out an area').click();
    byLabel(root, 'Annotate').click();
    press(root, at(20, 20));
    key(window, 'Escape');
    expect(field(root)).toBeNull();

    byLabel(root, 'Black out an area').click();
    key(window, 'Escape');
    expect(byLabel(root, 'Annotate').getAttribute('aria-pressed')).toBe('true');
    expect(onClose).not.toHaveBeenCalled();

    key(window, 'Escape');
    await flush();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('dismissed');
    expect(document.querySelector('pinmark-annotator')).toBeNull();
  });

  it('asks before throwing away annotations that are stored nowhere', async () => {
    const onClose = vi.fn();
    const root = await mount({ onClose });
    annotate(root, 'one');
    byLabel(root, 'Close annotator').click();
    await flush();
    expect(onClose).not.toHaveBeenCalled();
    byText(root, 'Keep').click();
    expect(byText(root, 'Send').hidden).toBe(false);
    byLabel(root, 'Close annotator').click();
    await flush();
    byText(root, 'Discard').click();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('dismissed');
  });

  it('asks despite a storage plugin when the host never restores drafts', async () => {
    const onClose = vi.fn();
    const root = await mount({ confirmClose: true, onClose }, [storage()]);
    annotate(root, 'one');
    byLabel(root, 'Close annotator').click();
    await flush();
    expect(onClose).not.toHaveBeenCalled();
    // The draft is stored here, so the question must not be about saving.
    expect(root.querySelector('.hint')!.textContent).toBe('Close and lose your annotations?');
    byText(root, 'Keep').click();

    // A picture without the annotations does not save them, their text does.
    write.mockImplementation(async ([item]) => {
      await Object.values((item as unknown as FakeClipboardItem).data)[0];
    });
    choose(root, 'Copy screenshot');
    await flush();
    byLabel(root, 'Close annotator').click();
    await flush();
    expect(onClose).not.toHaveBeenCalled();
    byText(root, 'Keep').click();
    choose(root, 'Copy text');
    await flush();
    byLabel(root, 'Close annotator').click();
    await flush();
    expect(onClose).toHaveBeenCalledWith('dismissed');
  });

  it('says so when a draft cannot be stored, and keeps the session', async () => {
    vi.useFakeTimers();
    const failing = storage(async () => {
      throw new Error('quota');
    });
    const root = await mount({}, [failing]);
    annotate(root, 'one');
    await vi.advanceTimersByTimeAsync(500);
    expect(notice(root)).toContain('Not saved on this device');
    expect(handle!.getSession().items).toHaveLength(1);
  });

  it('removes every node, listener and late callback on destroy', async () => {
    const added = vi.spyOn(window, 'addEventListener');
    const disconnect = vi.spyOn(ResizeObserver.prototype, 'disconnect');
    let finish = () => {};
    const slow: AnnotatorPlugin = {
      id: 'slow',
      kind: 'enricher',
      supports: ['sdk'],
      enrichItem: () => new Promise((resolve) => (finish = () => resolve({ extras: { slow: {} } }))),
    };
    const target = document.body.appendChild(document.createElement('div'));
    target.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const onSessionChange = vi.fn();
    const onActiveChange = vi.fn();
    const root = await mount(
      { layout: 'inline', target, onSessionChange, onActiveChange },
      [slow],
    );
    press(root, { clientX: 400, clientY: 300 });
    key(type(root, 'one'), 'Enter');
    expect(onSessionChange).toHaveBeenCalledTimes(1);

    handle!.destroy();
    handle!.destroy();
    finish();
    await flush();
    expect(document.querySelector('pinmark-annotator')).toBeNull();
    expect(onSessionChange).toHaveBeenCalledTimes(1);
    expect(onActiveChange.mock.calls).toEqual([[true], [false]]);
    expect(disconnect).toHaveBeenCalled();
    expect(added.mock.calls.length).toBeGreaterThan(0);
    for (const [, , options] of added.mock.calls) {
      expect((options as AddEventListenerOptions).signal?.aborted).toBe(true);
    }
    expect(key(window, 'Escape').defaultPrevented).toBe(false);
  });
});

describe('sending', () => {
  it('delivers the very blobs that the preview showed', async () => {
    const shown = vi.spyOn(URL, 'createObjectURL');
    const onClose = vi.fn();
    const store = storage();
    const root = await mount({ onClose }, [store]);
    byLabel(root, 'Black out an area').click();
    press(root, at(0, 0), at(20, 20));
    byLabel(root, 'Annotate').click();
    annotate(root, 'one', 60, 60);
    shown.mockClear();
    byText(root, 'Send').click();
    await flush();
    expect($(root, '.payload pre')!.textContent).toContain('1. (x: 60%, y: 60%) one');
    expect(deliver).not.toHaveBeenCalled();

    vi.useFakeTimers();
    byText(root, 'Send now').click();
    // Synchronous, because outputs may need the user activation of this click.
    expect(deliver).toHaveBeenCalledTimes(1);
    const payload = deliver.mock.calls[0]![0];
    const sent = payload.kind === 'bundle' && payload.cleanAsset?.kind === 'blob' && payload.cleanAsset.blob;
    expect(sent).toBeInstanceOf(Blob);
    expect(shown.mock.calls.map(([blob]) => blob)).toEqual([sent]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
    expect(store.pushHistory).toHaveBeenCalledTimes(1);
    expect(store.clearDraft).toHaveBeenCalledTimes(1);
  });

  it('leaves out of the preview what the output does not send', async () => {
    const shown = vi.spyOn(URL, 'createObjectURL');
    const wordsOnly: OutputPlugin = {
      ...outputs()[0]!,
      id: 'words-only',
      outgoing: (payload) =>
        payload.kind === 'bundle' ? { kind: 'text', text: payload.text } : payload,
    };
    const onClose = vi.fn();
    const store = storage();
    const root = await mount({ outputs: { send: 'words-only' }, onClose }, [wordsOnly, store]);
    annotate(root, 'one');
    shown.mockClear();
    byText(root, 'Send').click();
    await flush();
    expect($(root, '.payload pre')!.textContent).toContain('one');
    expect($(root, '.payload img')).toBeNull();
    expect(shown).not.toHaveBeenCalled();
    expect($(root, '.payload')!.textContent).toContain('the image is not sent');
    vi.useFakeTimers();
    byText(root, 'Send now').click();
    expect(deliver.mock.calls[0]![0]).toMatchObject({ cleanAsset: { kind: 'blob' } });
    // The picture was there to send and did not leave, so the session is not done.
    await vi.advanceTimersByTimeAsync(0);
    expect(notice(root)).toBe('Text sent. The image is not sent. Use “Export” to copy or download it.');
    await vi.advanceTimersByTimeAsync(5000);
    expect(onClose).not.toHaveBeenCalled();
    expect(store.pushHistory).not.toHaveBeenCalled();
    expect(store.clearDraft).not.toHaveBeenCalled();
  });

  describe('after the words alone, the picture follows through the export menu', () => {
    const onClose = vi.fn();
    let store: ReturnType<typeof storage>;
    /** The words are sent and the notice has named the export menu. */
    async function sendWords(): Promise<ShadowRoot> {
      onClose.mockReset();
      store = storage();
      const wordsOnly: OutputPlugin = {
        ...outputs()[0]!,
        id: 'words-only',
        outgoing: (payload) =>
          payload.kind === 'bundle' ? { kind: 'text', text: payload.text } : payload,
      };
      const root = await mount({ outputs: { send: 'words-only' }, onClose }, [wordsOnly, store]);
      annotate(root, 'one');
      byText(root, 'Send').click();
      await flush();
      vi.useFakeTimers();
      byText(root, 'Send now').click();
      await vi.advanceTimersByTimeAsync(0);
      expect(notice(root)).toContain('Use “Export”');
      return root;
    }
    const settle = async () => {
      await flush();
      await vi.advanceTimersByTimeAsync(5000);
    };

    it.each(['Copy screenshot', 'Download screenshot', 'Copy numbered image', 'Download image, copy Markdown'])(
      '"%s" makes it sent: one history entry, no draft, closed as sent',
      async (label) => {
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        const root = await sendWords();
        choose(root, label);
        await flush();
        expect(store.pushHistory).toHaveBeenCalledTimes(1);
        expect(store.clearDraft).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(5000);
        expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
        expect(store.pushHistory).toHaveBeenCalledTimes(1);
      },
    );

    it('takes the picture as it is then, with an area that was hidden in between', async () => {
      const crop = vi.spyOn(compositor, 'crop');
      const root = await sendWords();
      byLabel(root, 'Black out an area').click();
      press(root, at(0, 0), at(20, 20));
      choose(root, 'Copy screenshot');
      await settle();
      expect(crop.mock.calls.at(-1)![0].masks).toHaveLength(1);
      expect(store.pushHistory.mock.calls[0]![0].frames[0]!.redactionMasks).toHaveLength(1);
      expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
    });

    it('is not sent by a selected area, which is not the picture', async () => {
      const root = await sendWords();
      choose(root, 'Select an area…');
      press(root, at(10, 20), at(40, 60));
      byText(root, 'Copy').click();
      await settle();
      expect(write).toHaveBeenCalledTimes(1);
      expect(store.pushHistory).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('is not sent when an annotation was added since: its words have not left', async () => {
      const root = await sendWords();
      annotate(root, 'two', 30, 30);
      choose(root, 'Copy screenshot');
      await settle();
      expect(write).toHaveBeenCalledTimes(1);
      expect(store.pushHistory).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('is not sent by an export when nothing was sent before', async () => {
      const onClose = vi.fn();
      const store = storage();
      const root = await mount({ onClose }, [store]);
      annotate(root, 'one');
      vi.useFakeTimers();
      choose(root, 'Copy screenshot');
      await settle();
      expect(write).toHaveBeenCalledTimes(1);
      expect(store.pushHistory).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  it('keeps the session when delivery fails, and can retry', async () => {
    deliver.mockRejectedValueOnce(new Error('503'));
    const onClose = vi.fn();
    const root = await mount({ onClose });
    annotate(root, 'one');
    byText(root, 'Send').click();
    await flush();
    byText(root, 'Send now').click();
    await flush();
    expect($(root, '.problem')!.textContent).toContain('Sending failed (503)');
    expect(handle!.getSession().items).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
    byText(root, 'Try again').click();
    await flush();
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(notice(root)).toBe('Sent');
  });

  it('marks a preview that continues below the visible part', async () => {
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    const root = await mount();
    annotate(root, 'one');
    byText(root, 'Send').click();
    await flush();
    const body = $(root, '.payload')!;
    expect(body.hasAttribute('data-more')).toBe(true);
    body.scrollTop = 900;
    body.dispatchEvent(new Event('scroll'));
    expect(body.hasAttribute('data-more')).toBe(false);
    height.mockRestore();
  });

  it('prepares again when another output is chosen', async () => {
    const root = await mount();
    annotate(root, 'one');
    byText(root, 'Send').click();
    await flush();
    const select = $<HTMLSelectElement>(root, 'select')!;
    select.value = 'ai-clipboard-som';
    select.dispatchEvent(new Event('change'));
    await flush();
    expect($(root, '.payload pre')!.textContent).toContain('## User annotations');
    byText(root, 'Send now').click();
    expect(deliver.mock.calls[0]![0]).toMatchObject({ kind: 'bundle', annotatedPng: expect.any(Blob) });
  });
});

describe('exports', () => {

  it('without annotations disables Send but still exports the screenshot', async () => {
    const root = await mount();
    expect(byText(root, 'Send').disabled).toBe(true);
    expect($(root, '.hint')!.textContent).toBe('Click or drag to annotate');
    byLabel(root, 'Export').click();
    expect(byText(root, 'Copy text').disabled).toBe(true);
    expect(byText(root, 'Copy numbered image').disabled).toBe(true);
    expect($(root, '.menu-note')!.textContent).toContain('Add an annotation');
    byText(root, 'Copy screenshot').click();
    expect((await written('image/png')).type).toBe('image/png');
    await flush();
    expect(notice(root)).toBe('Image copied');
    expect(formatted.mock.calls[0]![0].items).toEqual([]);
  });

  it('starts the PNG write inside the click, with the image still pending', async () => {
    const root = await mount();
    annotate(root, 'one');
    byLabel(root, 'Export').click();
    const button = byText(root, 'Copy numbered image');
    expect(write).not.toHaveBeenCalled();
    button.dispatchEvent(new MouseEvent('click'));
    expect(write).toHaveBeenCalledTimes(1);
    expect(written('image/png')).toBeInstanceOf(Promise);
    expect((await written('image/png')).type).toBe('image/png');
  });

  it('copies text through the same synchronous path', async () => {
    const root = await mount();
    annotate(root, 'one');
    choose(root, 'Copy text');
    expect(write).toHaveBeenCalledTimes(1);
    expect(await (await written('text/plain')).text()).toContain('1. (x: 50%, y: 50%) one');
  });

  it('reports a clipboard write that never settles and frees the buttons', async () => {
    const root = await mount();
    vi.useFakeTimers();
    write.mockImplementation(() => new Promise(() => undefined));
    choose(root, 'Copy screenshot');
    await vi.advanceTimersByTimeAsync(3000);
    expect(notice(root)).toBe('Preparing image…');
    expect(byLabel(root, 'Export').disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(notice(root)).toContain('clipboard is not responding');
    expect(byLabel(root, 'Export').disabled).toBe(false);
  });

  it('names the downloaded file in the Markdown and includes the environment', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const root = await mount({ environment: ENV });
    choose(root, 'Download image, copy Markdown');
    const text = await (await written('text/plain')).text();
    await flush();
    const link = click.mock.contexts[0] as HTMLAnchorElement;
    expect(link.download).toMatch(/^pinmark-screenshot-\d{8}-\d{6}\.png$/);
    expect(text).toContain(`![${link.download}](${link.download})`);
    expect(text).toContain('## Environment');
    expect(text).not.toContain('/Users/');
  });

  describe('hiding an area while the picture is being drawn', () => {
    /** Pictures say how many hidden areas they were drawn with. The first one is held back. */
    function drawSlowly(): Array<() => void> {
      const draws: Array<() => void> = [];
      const draw = async ({ masks }: { masks: readonly unknown[] }) => {
        await new Promise<void>((resolve) => {
          draws.push(resolve);
          if (draws.length > 1) resolve();
        });
        return new Blob([`${masks.length} hidden`], { type: 'image/png' });
      };
      vi.spyOn(compositor, 'annotate').mockImplementation(draw);
      vi.spyOn(compositor, 'crop').mockImplementation(draw);
      return draws;
    }
    function downloads(): Blob[] {
      const blobs: Blob[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
      vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
        blobs.push(blob as Blob);
        return 'blob:test/1';
      });
      return blobs;
    }

    it.each(['Copy numbered image', 'Copy screenshot'])('%s waits for the new picture', async (label) => {
      const draws = drawSlowly();
      const root = await mount();
      annotate(root, 'one');
      byLabel(root, 'Black out an area').click();
      choose(root, label);
      await flush();
      expect(draws).toHaveLength(1);
      press(root, at(10, 10), at(30, 30));
      expect(handle!.getSession().frames[0]!.redactionMasks).toHaveLength(1);
      draws[0]!();
      expect(await (await written('image/png')).text()).toBe('1 hidden');
      expect(draws).toHaveLength(2);
    });

    it.each(['Download screenshot', 'Download image, copy Markdown'])('%s does too', async (label) => {
      const draws = drawSlowly();
      const root = await mount();
      const files = downloads();
      byLabel(root, 'Black out an area').click();
      choose(root, label);
      await flush();
      press(root, at(10, 10), at(30, 30));
      draws[0]!();
      await flush();
      expect(await Promise.all(files.map((file) => file.text()))).toEqual(['1 hidden']);
    });

    it('also for a selected area, and when an area is shown again', async () => {
      const draws = drawSlowly();
      const root = await mount();
      const files = downloads();
      byLabel(root, 'Black out an area').click();
      press(root, at(10, 10), at(30, 30));
      choose(root, 'Select an area…');
      press(root, at(5, 5), at(60, 60));
      byText(root, 'Download').click();
      await flush();
      key($(root, '.surface')!, 'z', { metaKey: true });
      expect(handle!.getSession().frames[0]!.redactionMasks).toHaveLength(0);
      draws[0]!();
      await flush();
      expect(await Promise.all(files.map((file) => file.text()))).toEqual(['0 hidden']);
    });
  });

  it('still downloads the file when the clipboard refuses', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    write.mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    const root = await mount();
    choose(root, 'Download image, copy Markdown');
    await flush();
    expect(click).toHaveBeenCalledTimes(1);
    expect(notice(root)).toContain('blocked clipboard access');
  });

  it('explains a linked image without pixels and stops offering image exports', async () => {
    write.mockImplementation(async ([item]) => {
      await Object.values((item as unknown as FakeClipboardItem).data)[0];
    });
    const root = await mount({
      frame: makeFrame({ asset: { kind: 'url', url: 'https://cdn.example/a.png', reason: 'cors' } }),
    });
    choose(root, 'Copy screenshot');
    await flush();
    expect(notice(root)).toContain('does not allow reading its pixels');
    byLabel(root, 'Export').click();
    expect(byText(root, 'Copy screenshot').disabled).toBe(true);
  });

  it('exports the whole image although the only annotation is a box', async () => {
    const root = await mount();
    press(root, at(10, 20), at(40, 60));
    key(type(root, 'box'), 'Enter');
    choose(root, 'Copy screenshot');
    await flush();
    byText(root, 'Send').click();
    await flush();
    const select = $<HTMLSelectElement>(root, '#output')!;
    select.value = 'screenshot-export';
    select.dispatchEvent(new Event('change'));
    await flush();
    expect(formatted.mock.calls.map(([session]) => session.items)).toEqual([[], []]);
  });

  it('says that a linked image is left out, without blaming its site for an output that never asked', async () => {
    const asset = { kind: 'url', url: 'https://cdn.example/a.png', reason: 'cors' } as const;
    const textOnly: OutputPlugin = {
      id: 'text-only',
      kind: 'output',
      label: 'Text only',
      supports: ['sdk'],
      deliver,
      format: async () => ({ kind: 'bundle', text: 'just text' }),
    };
    write.mockImplementation(async ([item]) => {
      await Object.values((item as unknown as FakeClipboardItem).data)[0];
    });
    const root = await mount(
      { frame: makeFrame({ asset }), outputs: { send: 'text-only', annotated: 'text-only' } },
      [textOnly],
    );
    annotate(root, 'one');
    byText(root, 'Send').click();
    await flush();
    expect($(root, '.payload')!.textContent).toContain('Text only: the image is not sent');
    byText(root, 'Back').click();
    choose(root, 'Copy numbered image');
    await flush();
    expect(notice(root)).toContain('The pixels of this image are not available');
    expect(root.textContent).not.toContain('does not allow reading its pixels');
  });

  it('hands the selected area to the screenshot output as its only box', async () => {
    const root = await mount();
    annotate(root, 'one');
    choose(root, 'Select an area…');
    press(root, at(10, 20), at(40, 60));
    byText(root, 'Copy').click();
    expect(write).toHaveBeenCalledTimes(1);
    await flush();
    expect(formatted.mock.calls[0]![0].items.map((item) => item.shape)).toEqual([
      {
        kind: 'box',
        bboxPct: {
          x: expect.closeTo(10, 9),
          y: expect.closeTo(20, 9),
          w: expect.closeTo(30, 9),
          h: expect.closeTo(40, 9),
        },
      },
    ]);
    expect(handle!.getSession().items.map((item) => item.comment)).toEqual(['one']);
  });
});

describe('black areas', () => {
  it('adds and removes them without creating annotations', async () => {
    const root = await mount();
    byLabel(root, 'Black out an area').click();
    press(root, at(10, 10));
    press(root, at(10, 10), at(30, 30));
    expect(handle!.getSession().frames[0]!.redactionMasks).toHaveLength(1);
    expect(handle!.getSession().items).toEqual([]);
    byLabel(root, 'Remove black area 1').click();
    expect(handle!.getSession().frames[0]!.redactionMasks).toEqual([]);
  });

  it('counts manual redaction masks beyond initial auto-detected masks as dirty on confirmClose', async () => {
    const onClose = vi.fn();
    const autoMask = { x: 0, y: 0, w: 10, h: 10 };
    const root = await mount(
      { confirmClose: true, onClose, frame: makeFrame({ redactionMasks: [autoMask] }) },
      [storage()],
    );

    // Closing immediately with only the initial auto-detected mask does not ask.
    byLabel(root, 'Close annotator').click();
    await flush();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('dismissed');

    // Mount again with the same auto-detected mask, then draw a manual mask.
    onClose.mockReset();
    const root2 = await mount(
      { confirmClose: true, onClose, frame: makeFrame({ redactionMasks: [autoMask] }) },
      [storage()],
    );
    byLabel(root2, 'Black out an area').click();
    press(root2, at(20, 20), at(40, 40));
    expect(handle!.getSession().frames[0]!.redactionMasks).toHaveLength(2);

    byLabel(root2, 'Close annotator').click();
    await flush();
    expect(onClose).not.toHaveBeenCalled();
    expect($(root2, '.hint')!.textContent).toBe('Close and lose your annotations?');
    expect(root2.activeElement).toBe(byText(root2, 'Keep'));

    // Clicking Keep restores focus to the canvas surface.
    byText(root2, 'Keep').click();
    expect(root2.activeElement).toBe($(root2, '.surface'));

    // Removing the manual mask returns to clean state and closes without asking.
    byLabel(root2, 'Remove black area 2').click();
    byLabel(root2, 'Close annotator').click();
    await flush();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('dismissed');
  });
});

describe('P0.4 Escape repeat guard, deep shadow returnFocusTo & theme', () => {
  it('ignores repeated top-level Escape keydowns so holding Esc never cascades', async () => {
    const onClose = vi.fn();
    const root = await mount({ onClose }, [storage()]);
    byLabel(root, 'Export').click();
    expect($(root, '.menu')).not.toBeNull();

    // Held Escape (repeat: true) is swallowed without closing the menu or the annotator.
    const held = key(window, 'Escape', { repeat: true });
    expect(held.defaultPrevented).toBe(true);
    expect($(root, '.menu')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Non-repeat Escape closes the menu only; another held Escape does not close the layer.
    key(window, 'Escape', { repeat: false });
    expect($(root, '.menu')).toBeNull();
    key(window, 'Escape', { repeat: true });
    await flush();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('guards mountAnnotatorStatus Escape against event.repeat and applies theme', () => {
    const onCancel = vi.fn();
    const status = mountAnnotatorStatus(document.body, {
      theme: 'dark',
      language: 'en',
      onCancel,
      onRetry: vi.fn(),
    });
    const hostEl = document.querySelector<HTMLElement>('pinmark-annotator')!;
    expect(hostEl.dataset.theme).toBe('dark');
    key(window, 'Escape', { repeat: true });
    expect(onCancel).not.toHaveBeenCalled();
    key(window, 'Escape', { repeat: false });
    expect(onCancel).toHaveBeenCalledTimes(1);
    status.destroy();
  });

  it('captures deepActiveElement inside an open shadow host and restores focus on close', async () => {
    const outer = document.createElement('div');
    const outerShadow = outer.attachShadow({ mode: 'open' });
    const trigger = document.createElement('button');
    outerShadow.append(trigger);
    document.body.append(outer);
    trigger.focus();

    const root = await mount({}, [storage()]);
    expect(root.activeElement).toBe($(root, '.surface'));
    byLabel(root, 'Close annotator').click();
    await flush();
    expect(outerShadow.activeElement).toBe(trigger);
  });

  it('applies initial dark theme and supports runtime handle.setTheme()', async () => {
    const root = await mount({ theme: 'dark' });
    const hostEl = document.querySelector<HTMLElement>('pinmark-annotator')!;
    expect(hostEl.dataset.theme).toBe('dark');
    expect(handle!.setTheme('light')).toBe('light');
    expect(hostEl.dataset.theme).toBe('light');
    expect(handle!.setTheme('dark')).toBe('dark');
    expect(hostEl.dataset.theme).toBe('dark');

    // Toolbar theme toggle button switches live between dark and light.
    const themeBtn = $<HTMLButtonElement>(root, '[data-action="theme"]')!;
    expect(themeBtn).not.toBeNull();
    expect(themeBtn.getAttribute('aria-label')).toBe('Switch to light theme');
    themeBtn.click();
    expect(hostEl.dataset.theme).toBe('light');
    expect(themeBtn.getAttribute('aria-label')).toBe('Switch to dark theme');
    themeBtn.click();
    expect(hostEl.dataset.theme).toBe('dark');
  });

  it('marks .marks with data-editing while a note editor is open', async () => {
    const root = await mount();
    const marksEl = $(root, '.marks')!;
    expect(marksEl.hasAttribute('data-editing')).toBe(false);
    press(root, at(20, 20), at(45, 45));
    expect(marksEl.hasAttribute('data-editing')).toBe(true);
    key(field(root)!, 'Escape');
    expect(marksEl.hasAttribute('data-editing')).toBe(false);
  });

  it('keeps discard warning and loading status hints non-passive on mobile (M2)', async () => {
    const root = await mount({ confirmClose: true });
    const hintEl = $(root, '.hint')!;
    expect(hintEl.hasAttribute('data-passive')).toBe(true);

    annotate(root, 'keep me');
    byLabel(root, 'Close annotator').click();
    expect(hintEl.textContent).toContain('lose your annotations');
    expect(hintEl.hasAttribute('data-passive')).toBe(false);

    const statusContainer = document.createElement('div');
    document.body.append(statusContainer);
    const statusHandle = mountAnnotatorStatus(statusContainer, {
      language: 'en',
      onCancel: vi.fn(),
      onRetry: vi.fn(),
    });
    const statusHint = statusContainer.querySelector('pinmark-annotator')!.shadowRoot!.querySelector('.hint')!;
    expect(statusHint.textContent).toBe('Loading image…');
    expect(statusHint.hasAttribute('data-passive')).toBe(false);
    statusHandle.destroy();
    statusContainer.remove();
  });

  it('allows wheel scrolling inside fullscreen export .menu while blocking outer canvas wheel (M3)', async () => {
    const root = await mount();
    byLabel(root, 'Export').click();
    const menuEl = $(root, '.menu')!;
    const menuItem = menuEl.querySelector('.menu-item')!;
    const surfaceEl = $(root, '.surface')!;

    const onMenu = new WheelEvent('wheel', { deltaY: 60, bubbles: true, composed: true, cancelable: true });
    menuEl.dispatchEvent(onMenu);
    expect(onMenu.defaultPrevented).toBe(false);

    const onItem = new WheelEvent('wheel', { deltaY: 60, bubbles: true, composed: true, cancelable: true });
    menuItem.dispatchEvent(onItem);
    expect(onItem.defaultPrevented).toBe(false);

    const onSurface = new WheelEvent('wheel', { deltaY: 60, bubbles: true, composed: true, cancelable: true });
    surfaceEl.dispatchEvent(onSurface);
    expect(onSurface.defaultPrevented).toBe(true);
  });

  it('clamps inspector max-height after editor lift and prioritizes inspector keyboard focus/Escape (M4)', async () => {
    const prevW = window.innerWidth;
    const prevH = window.innerHeight;
    try {
      const root = await mount();
      annotate(root, 'mobile note');

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 667 });
      const bar = $<HTMLElement>(root, '.capsule')!;
      bar.getBoundingClientRect = () => new DOMRect(12, 613, 351, 42);

      // Reopen the note on a narrow viewport so it docks and lifts .above by ~120px.
      $(root, '.pin')!.click();
      const noteEl = $<HTMLElement>(root, '.note')!;
      Object.defineProperty(noteEl, 'offsetHeight', { configurable: true, value: 112 });
      // Trigger openInspector while the docked note is open so render() updates lift + --popover-max-h.
      byLabel(root, 'Dev info').click();

      const above = $<HTMLElement>(root, '.above')!;
      const liftPx = Number.parseFloat(above.style.getPropertyValue('--lift')) || 0;
      const maxH = Number.parseFloat(above.style.getPropertyValue('--popover-max-h'));
      expect(liftPx).toBe(120);
      // Must leave >= 12px top margin: 613 - 10 - lift - maxH >= 12.
      expect(613 - 10 - liftPx - maxH).toBeGreaterThanOrEqual(12);

      // Focus stays inside inspector on Tab and Escape dismisses inspector before the note editor.
      const inspectorEl = $(root, '.inspector')!;
      expect(inspectorEl.contains(root.activeElement)).toBe(true);
      key(inspectorEl, 'Tab');
      expect(inspectorEl.contains(root.activeElement)).toBe(true);

      key(inspectorEl, 'Escape');
      expect($(root, '.inspector')).toBeNull();
      expect(field(root)).not.toBeNull();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: prevW });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: prevH });
    }
  });

  it('preserves keyboard focus on live mask controls across programmatic and system theme changes (M5)', async () => {
    let dark = false;
    const listeners: Array<(e: MediaQueryListEvent) => void> = [];
    const origMatchMedia = window.matchMedia;
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
      if (query === '(prefers-color-scheme: dark)') {
        return {
          get matches() {
            return dark;
          },
          media: query,
          addEventListener: (_type: string, fn: EventListenerOrEventListenerObject) => {
            if (typeof fn === 'function') listeners.push(fn as (e: MediaQueryListEvent) => void);
          },
          removeEventListener: vi.fn(),
        } as unknown as MediaQueryList;
      }
      return origMatchMedia.call(window, query);
    });

    const root = await mount({ theme: 'auto' });
    byLabel(root, 'Black out an area').click();
    press(root, at(20, 20), at(45, 45));
    const removeBtn = byLabel(root, 'Remove black area 1');
    removeBtn.focus();
    expect(root.activeElement).toBe(removeBtn);

    // 1) System prefers-color-scheme change in auto mode.
    dark = true;
    listeners.forEach((fn) => fn({ matches: true } as MediaQueryListEvent));
    expect(removeBtn.isConnected).toBe(true);
    expect(root.activeElement).toBe(removeBtn);
    expect($<HTMLButtonElement>(root, '[data-action="theme"]')!.getAttribute('aria-label')).toBe(
      'Switch to light theme',
    );

    // 2) Programmatic handle.setTheme() call.
    handle!.setTheme('light');
    expect(removeBtn.isConnected).toBe(true);
    expect(root.activeElement).toBe(removeBtn);
    expect($<HTMLButtonElement>(root, '[data-action="theme"]')!.getAttribute('aria-label')).toBe(
      'Switch to dark theme',
    );
  });
});

describe('arrows, direct manipulation & coalesced keyboard nudges', () => {
  it('draws an arrow in arrow tool mode, flips/bends it, re-enriches and undoes', async () => {
    const enrichItem = vi.fn(async () => ({ extras: { spy: { seen: true } } }));
    const root = await mount({}, [
      { id: 'spy', kind: 'enricher', supports: ['sdk'], enrichItem },
    ]);

    byLabel(root, 'Arrow').click();
    expect(byLabel(root, 'Arrow').getAttribute('aria-pressed')).toBe('true');
    expect($(root, '.hint')!.textContent).toBe('Drag to draw an arrow');

    press(root, at(20, 30), at(70, 60));
    key(type(root, 'Move here'), 'Enter');
    const [item] = handle!.getSession().items;
    expect(item!.shape).toEqual({
      kind: 'arrow',
      fromPct: { x: expect.closeTo(20, 5), y: expect.closeTo(30, 5) },
      toPct: { x: expect.closeTo(70, 5), y: expect.closeTo(60, 5) },
    });
    expect(root.querySelectorAll('.arrow-group:not(.arrow-preview)')).toHaveLength(1);
    expect(enrichItem).toHaveBeenCalledTimes(1);

    // Select arrow to reveal flip button, click flip -> updates shape & triggers re-enrichment.
    $(root, '.pin')!.click();
    const flipBtn = $<HTMLButtonElement>(root, '.arrow-flip')!;
    expect(flipBtn.hidden).toBe(false);
    flipBtn.click();
    const flipped = handle!.getSession().items[0]!.shape;
    expect(flipped).toEqual({
      kind: 'arrow',
      fromPct: { x: expect.closeTo(70, 5), y: expect.closeTo(60, 5) },
      toPct: { x: expect.closeTo(20, 5), y: expect.closeTo(30, 5) },
    });
    expect(enrichItem).toHaveBeenCalledTimes(2);

    // Close editor and undo flip.
    key(field(root)!, 'Escape');
    key($(root, '.pin')!, 'z', { metaKey: true });
    expect(handle!.getSession().items[0]!.shape).toEqual({
      kind: 'arrow',
      fromPct: { x: expect.closeTo(20, 5), y: expect.closeTo(30, 5) },
      toPct: { x: expect.closeTo(70, 5), y: expect.closeTo(60, 5) },
    });
  });

  it('coalesces rapid keyboard arrow nudges within 600ms into one undo step', async () => {
    vi.useFakeTimers();
    const root = await mount();
    annotate(root, 'nudge me', 50, 50);
    const pin = $<HTMLButtonElement>(root, '.pin')!;
    pin.focus();

    // Rapid burst of 3 nudges within 600ms: +0.5% x, +0.5% x, +5% y (Shift).
    key(pin, 'ArrowRight');
    vi.advanceTimersByTime(100);
    key(pin, 'ArrowRight');
    vi.advanceTimersByTime(100);
    key(pin, 'ArrowDown', { shiftKey: true });

    expect(handle!.getSession().items[0]!.shape).toEqual({
      kind: 'pin',
      pointPct: { x: expect.closeTo(51, 5), y: expect.closeTo(55, 5) },
    });

    // Wait > 600ms, then nudge left once -> separate undo step.
    vi.advanceTimersByTime(700);
    key(pin, 'ArrowLeft');
    expect(handle!.getSession().items[0]!.shape).toEqual({
      kind: 'pin',
      pointPct: { x: expect.closeTo(50.5, 5), y: expect.closeTo(55, 5) },
    });

    // First Cmd+Z undoes only the post-gap nudge.
    key(pin, 'z', { metaKey: true });
    expect(handle!.getSession().items[0]!.shape).toEqual({
      kind: 'pin',
      pointPct: { x: expect.closeTo(51, 5), y: expect.closeTo(55, 5) },
    });

    // Second Cmd+Z undoes the entire 3-key rapid burst back to (50, 50).
    key(pin, 'z', { metaKey: true });
    expect(handle!.getSession().items[0]!.shape).toEqual({
      kind: 'pin',
      pointPct: { x: expect.closeTo(50, 5), y: expect.closeTo(50, 5) },
    });
  });

  it('resizes a box via corner handle and undoes cleanly', async () => {
    const root = await mount();
    press(root, at(20, 20), at(50, 50));
    key(type(root, 'box'), 'Enter');
    $(root, '.pin')!.click();
    const se = $<HTMLButtonElement>(root, '.resize-handle[data-corner="se"]')!;
    expect(se.hidden).toBe(false);
    se.dispatchEvent(
      new PointerEvent('pointerdown', { ...at(50, 50), button: 0, isPrimary: true, pointerId: 2, bubbles: true }),
    );
    se.dispatchEvent(
      new PointerEvent('pointermove', { ...at(70, 60), button: 0, isPrimary: true, pointerId: 2, bubbles: true }),
    );
    se.dispatchEvent(
      new PointerEvent('pointerup', { ...at(70, 60), button: 0, isPrimary: true, pointerId: 2, bubbles: true }),
    );
    expect(handle!.getSession().items[0]!.shape).toEqual({
      kind: 'box',
      bboxPct: {
        x: expect.closeTo(20, 5),
        y: expect.closeTo(20, 5),
        w: expect.closeTo(50, 5),
        h: expect.closeTo(40, 5),
      },
    });
  });
});

describe('JSON export preview & menu', () => {
  const jsonPlugin = (): OutputPlugin => ({
    id: 'json-export',
    kind: 'output',
    label: 'Structured JSON',
    labels: { en: 'Structured JSON', zh: '结构化 JSON' },
    supports: ['sdk'],
    delivery: () => 'clipboard',
    format: async (session, _o, { text }) => ({
      kind: 'json',
      data: text.formatSessionJson(session),
      filename: 'pinmark-annotations.json',
    }),
    deliver,
  });

  it('renders formatted JSON preview with summary and exports via Copy JSON & Download JSON', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const root = await mount({ outputs: { send: 'json-export', json: 'json-export' } }, [
      jsonPlugin(),
    ]);
    annotate(root, 'Check alignment', 25, 40);

    // Send preview renders JSON summary + formatted JSON block with no missing-image warning.
    byText(root, 'Copy for AI').click();
    await flush();
    expect($(root, '.json-summary')!.textContent).toContain('pinmark-annotations.json');
    expect($(root, '.json-summary')!.textContent).toContain('1 annotation');
    const pre = $(root, 'pre.json-preview')!.textContent!;
    expect(JSON.parse(pre)).toMatchObject({
      version: 1,
      annotations: [{ seq: 1, comment: 'Check alignment' }],
    });
    expect($(root, '.payload')!.textContent).not.toContain('image is not copied');
    byText(root, 'Back').click();

    // Export menu Copy JSON.
    choose(root, 'Copy JSON');
    const copied = await (await written('text/plain')).text();
    await flush();
    expect(JSON.parse(copied)).toMatchObject({
      annotations: [{ seq: 1, comment: 'Check alignment' }],
    });
    expect(notice(root)).toBe('JSON copied');

    // Export menu Download JSON.
    choose(root, 'Download JSON');
    await flush();
    expect(click).toHaveBeenCalledTimes(1);
    const link = click.mock.contexts[0] as HTMLAnchorElement;
    expect(link.download).toBe('pinmark-annotations.json');
    expect(notice(root)).toBe('JSON downloaded');
  });
});

describe('RetakeBar flow, pendingFrame swap, HoverHighlight & Inspector', () => {
  it('runs RetakeBar with pointer pass-through, engine switching, and frame/mask replacement', async () => {
    const retakenFrame = makeFrame({
      id: 'frame-2',
      redactionMasks: [{ x: 5, y: 5, w: 15, h: 10 }],
    });
    const onRetake = vi.fn(async () => ({ frame: retakenFrame }));
    const root = await mount({
      onRetake,
      retakeEngines: ['display-media', 'snapdom'],
      activeRetakeEngine: 'display-media',
    });
    const hostEl = document.querySelector<HTMLElement>('pinmark-annotator')!;
    annotate(root, 'Before retake');

    // Click Retake -> canvas hides, host becomes pointer-events: none, RetakeBar mounts.
    byLabel(root, 'Retake screenshot').click();
    expect(hostEl.style.getPropertyValue('pointer-events')).toBe('none');
    expect($(root, '.retake-bar')).not.toBeNull();
    expect($(root, '.dock')!.hidden).toBe(true);

    // Switch engine via overflow menu and trigger capture via Space key.
    root.querySelector<HTMLButtonElement>('[data-action="engine"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-engine="snapdom"]')!.click();
    key(window, ' ', { code: 'Space' });
    await flush();

    expect(onRetake).toHaveBeenCalledWith('snapdom');
    expect($(root, '.retake-bar')).toBeNull();
    expect(hostEl.style.getPropertyValue('pointer-events')).toBe('auto');
    expect(handle!.getSession().frames[0]!.id).toBe('frame-2');
    expect(handle!.getSession().frames[0]!.redactionMasks).toHaveLength(1);
    expect(handle!.getSession().items[0]!.frameId).toBe('frame-2');
  });

  it('seamlessly swaps background pendingFrame while preserving annotations, manual masks and undo', async () => {
    let resolveUpgrade!: (value: { frame: AnnotationFrame }) => void;
    const pendingFrame = new Promise<{ frame: AnnotationFrame }>((resolve) => {
      resolveUpgrade = resolve;
    });
    const root = await mount({ pendingFrame });

    // User annotates and draws a manual mask on the initial placeholder frame.
    annotate(root, 'Live note', 40, 40);
    byLabel(root, 'Black out an area').click();
    press(root, at(10, 10), at(25, 25));

    // Background HD frame resolves with an auto-detected mask.
    resolveUpgrade({
      frame: makeFrame({
        id: 'frame-hd',
        redactionMasks: [{ x: 70, y: 70, w: 10, h: 10 }],
      }),
    });
    await flush();

    const session = handle!.getSession();
    expect(session.frames[0]!.id).toBe('frame-hd');
    // Both auto-detected HD mask and user's manual mask are kept.
    expect(session.frames[0]!.redactionMasks).toHaveLength(2);
    expect(session.items[0]!.frameId).toBe('frame-hd');
    // Media stayed ready without reverting to loading skeleton.
    expect($(root, '.media')!.dataset.state).toBe('ready');

    // Undo still works across the frame-id swap without throwing.
    key($(root, '.surface')!, 'z', { metaKey: true });
    expect(handle!.getSession().frames[0]!.redactionMasks).toHaveLength(0);
  });

  it('blocks send/preview and image exports while pendingFrame is pending, then unlocks on resolve', async () => {
    let resolveUpgrade!: (value: { frame: AnnotationFrame }) => void;
    const pendingFrame = new Promise<{ frame: AnnotationFrame }>((resolve) => {
      resolveUpgrade = resolve;
    });
    const root = await mount({ pendingFrame });

    expect($(root, '.hint')!.textContent).toBe('Capturing page screenshot…');
    expect(notice(root)).toBe('Capturing page screenshot…');

    // Annotating remains usable while background capture runs, but send/preview is blocked.
    annotate(root, 'Check hero', 40, 40);
    expect(byText(root, 'Send').disabled).toBe(true);
    key($(root, '.surface')!, 'Enter', { metaKey: true });
    expect($(root, '.preview')).toBeNull();
    expect(notice(root)).toContain('still capturing');

    // Image exports are disabled in the export menu so the 1x1 placeholder cannot be exported.
    byLabel(root, 'Export').click();
    expect(byText(root, 'Copy screenshot').disabled).toBe(true);
    expect(byText(root, 'Copy numbered image').disabled).toBe(true);
    key(window, 'Escape');

    // Once pendingFrame resolves, send/preview succeeds with the upgraded frame.
    const hdBlob = new Blob(['hd-frame'], { type: 'image/png' });
    resolveUpgrade({
      frame: makeFrame({
        id: 'frame-hd',
        asset: { kind: 'blob', blob: hdBlob, mime: 'image/png', source: 'browser-screenshot' },
      }),
    });
    await flush();

    expect(byText(root, 'Send').disabled).toBe(false);
    expect(notice(root)).toBeNull();
    byText(root, 'Send').click();
    await flush();
    expect($(root, '.preview')).not.toBeNull();
    byText(root, 'Send now').click();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(handle!.getSession().frames[0]!.id).toBe('frame-hd');
  });

  it('surfaces pendingFrame rejection, blocks sending the 1x1 placeholder, and recovers via retake', async () => {
    let rejectUpgrade!: (reason?: unknown) => void;
    const pendingFrame = new Promise<{ frame: AnnotationFrame }>((_resolve, reject) => {
      rejectUpgrade = reject;
    });
    const retakenFrame = makeFrame({ id: 'frame-retaken' });
    const onRetake = vi.fn(async () => ({ frame: retakenFrame }));
    const root = await mount({
      pendingFrame,
      onRetake,
      retakeEngines: ['snapdom', 'display-media'],
      activeRetakeEngine: 'snapdom',
    });

    annotate(root, 'Broken button', 50, 50);

    const blankErr = Object.assign(new Error('Page snapshot rendered blank; try browser capture'), {
      code: 'SNAPSHOT_BLANK',
      wordings: {
        en: 'Page snapshot rendered blank; try browser capture',
        zh: '页面重绘为空白，请改用浏览器截屏',
      },
    });
    rejectUpgrade(blankErr);
    await flush();

    // Error is surfaced in both notice and hint, Retake stays available, send/export stay blocked.
    expect(notice(root)).toContain('Page snapshot rendered blank; try browser capture');
    expect($(root, '.hint')!.textContent).toContain('Page screenshot failed');
    expect(byText(root, 'Send').disabled).toBe(true);
    expect(byLabel(root, 'Retake screenshot').disabled).toBe(false);

    // Cmd+Enter cannot bypass the guard to send the 1x1 placeholder.
    key($(root, '.surface')!, 'Enter', { metaKey: true });
    expect($(root, '.preview')).toBeNull();
    expect(deliver).not.toHaveBeenCalled();

    byLabel(root, 'Export').click();
    expect(byText(root, 'Copy screenshot').disabled).toBe(true);
    expect(byText(root, 'Download screenshot').disabled).toBe(true);
    key(window, 'Escape');

    // Recovering via Retake clears the failed state and unlocks send/preview.
    byLabel(root, 'Retake screenshot').click();
    key(window, ' ', { code: 'Space' });
    await flush();
    $(root, '.media img')!.dispatchEvent(new Event('load'));

    expect(onRetake).toHaveBeenCalledOnce();
    expect(byText(root, 'Send').disabled).toBe(false);
    byText(root, 'Send').click();
    await flush();
    expect($(root, '.preview')).not.toBeNull();
    byText(root, 'Send now').click();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(handle!.getSession().frames[0]!.id).toBe('frame-retaken');
  });

  it('snaps pins to hovered element center, bypasses with Alt, and snaps arrow ends to edge midpoints', async () => {
    const targetRect = {
      x: MEDIA.x + MEDIA.w * 0.2,
      y: MEDIA.y + MEDIA.h * 0.2,
      w: MEDIA.w * 0.2,
      h: MEDIA.h * 0.2,
    };
    const endRect = {
      x: MEDIA.x + MEDIA.w * 0.6,
      y: MEDIA.y + MEDIA.h * 0.6,
      w: MEDIA.w * 0.2,
      h: MEDIA.h * 0.2,
    };
    const resolveMagneticTarget = vi.fn((pt: { x: number; y: number }) => {
      if (
        pt.x >= targetRect.x &&
        pt.x <= targetRect.x + targetRect.w &&
        pt.y >= targetRect.y &&
        pt.y <= targetRect.y + targetRect.h
      ) {
        return { rect: targetRect, tagName: 'BUTTON', label: 'btn-a' };
      }
      if (
        pt.x >= endRect.x &&
        pt.x <= endRect.x + endRect.w &&
        pt.y >= endRect.y &&
        pt.y <= endRect.y + endRect.h
      ) {
        return { rect: endRect, tagName: 'DIV', label: 'box-b' };
      }
      return null;
    });

    const root = await mount({ resolveMagneticTarget });
    expect($(root, '.hover-highlight')).not.toBeNull();

    // Clicking off-center inside targetRect snaps pin to its center (30%, 30%).
    press(root, at(22, 22));
    key(type(root, 'snapped pin'), 'Enter');
    expect(handle!.getSession().items[0]!.shape).toEqual({
      kind: 'pin',
      pointPct: { x: expect.closeTo(30, 4), y: expect.closeTo(30, 4) },
    });

    // Holding Alt bypasses snapping for freehand placement (22%, 22%).
    const surfaceEl = $(root, '.surface')!;
    surfaceEl.dispatchEvent(
      new PointerEvent('pointerdown', { ...at(22, 22), altKey: true, button: 0, isPrimary: true, pointerId: 1, bubbles: true }),
    );
    surfaceEl.dispatchEvent(
      new PointerEvent('pointerup', { ...at(22, 22), altKey: true, button: 0, isPrimary: true, pointerId: 1, bubbles: true }),
    );
    key(type(root, 'freehand pin'), 'Enter');
    expect(handle!.getSession().items[1]!.shape).toEqual({
      kind: 'pin',
      pointPct: { x: expect.closeTo(22, 4), y: expect.closeTo(22, 4) },
    });

    // Arrow endpoints snap to nearest edge midpoints of start/end elements.
    byLabel(root, 'Arrow').click();
    // Near right edge of targetRect (39%, 30%) -> right midpoint (40%, 30%).
    // Near left edge of endRect (61%, 70%) -> left midpoint (60%, 70%).
    press(root, at(39, 30), at(61, 70));
    key(type(root, 'snapped arrow'), 'Enter');
    expect(handle!.getSession().items[2]!.shape).toEqual({
      kind: 'arrow',
      fromPct: { x: expect.closeTo(40, 4), y: expect.closeTo(30, 4) },
      toPct: { x: expect.closeTo(60, 4), y: expect.closeTo(70, 4) },
    });
  });

  it('toggles Dev info inspector popover showing enriched DOM and diagnostics, and closes on Escape', async () => {
    const domEnricher: AnnotatorPlugin = {
      id: 'dom-hybrid-enricher',
      kind: 'enricher',
      supports: ['sdk'],
      capabilities: ['read:dom'],
      enrichItem: async () => ({
        dom: {
          status: 'matched',
          capturedAt: Date.now(),
          matches: [
            {
              tagName: 'BUTTON',
              cssSelector: 'button.pay-now',
              confidence: 'high',
              testId: 'pay-btn',
              interactiveState: { disabled: true },
            },
          ],
        },
      }),
    };
    const consoleEnricher: AnnotatorPlugin = {
      id: 'console-errors',
      kind: 'enricher',
      supports: ['sdk'],
      enrichItem: async () => ({
        extras: {
          'console-errors': {
            entries: [{ level: 'error', message: 'Payment API failed', at: Date.now() }],
          },
        },
      }),
    };
    const root = await mount({}, [domEnricher, consoleEnricher]);
    annotate(root, 'Button broken');
    await flush();

    // Toggle open from capsule.
    const inspectBtn = $<HTMLButtonElement>(root, 'button[aria-label="Dev info"]')!;
    inspectBtn.click();
    const popover = $(root, '.inspector');
    expect(popover).not.toBeNull();
    expect(inspectBtn.getAttribute('aria-expanded')).toBe('true');
    expect(popover!.textContent).toContain('button.pay-now');
    expect(popover!.textContent).toContain('pay-btn');
    expect(popover!.textContent).toContain('disabled');
    expect(popover!.textContent).toContain('Payment API failed');

    // Escape closes inspector without closing annotator.
    key(popover!, 'Escape');
    expect($(root, '.inspector')).toBeNull();
    expect(inspectBtn.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('pinmark-annotator')).not.toBeNull();
  });
});
