import type { AnnotationFrame, CapturePlugin, EnricherPlugin, OutputPlugin, StoragePlugin } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Annotator, CustomAnnotatorOptions } from './custom.js';
import { createAnnotator, imageFromClipboardEvent, imageFromDataTransfer } from './custom.js';

/**
 * Every way to leave while `open` is still waiting. What must not remain: frames in the host,
 * object URLs, layers, and a result that lands in the next run.
 */

let frames = 0;
const makeFrame = (): AnnotationFrame => ({
  id: `frame-${++frames}`,
  surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600 },
  asset: { kind: 'url', url: 'https://a.example/x.png', reason: 'cors' },
  redactionMasks: [],
});
type Capture = CapturePlugin['capture'];
const capturing = (run: Capture = async () => ({ frame: makeFrame() })) => ({
  id: 'cap',
  kind: 'capture' as const,
  supports: ['sdk' as const],
  canCapture: () => true,
  capture: vi.fn<Capture>(run),
});
const output: OutputPlugin = {
  id: 'out',
  kind: 'output',
  label: 'Out',
  supports: ['sdk'],
  format: async () => ({ kind: 'text', text: '' }),
  deliver: async () => undefined,
};
const storage = (loadDraft: StoragePlugin['loadDraft']): StoragePlugin => ({
  id: 'mem',
  kind: 'storage',
  supports: ['sdk'],
  saveDraft: async () => undefined,
  loadDraft,
  clearDraft: async () => undefined,
  pushHistory: async () => undefined,
  listHistory: async () => [],
  purgeExpired: async () => 0,
});
const isMediaTarget = (value: unknown): value is { element: HTMLImageElement; blob: Blob } =>
  typeof value === 'object' &&
  value !== null &&
  'element' in value &&
  value.element instanceof HTMLImageElement &&
  'blob' in value &&
  value.blob instanceof Blob;
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

let annotator: Annotator<void | Blob>;
const create = (options: Partial<CustomAnnotatorOptions> = {}) =>
  (annotator = createAnnotator({ plugins: [capturing(), output], ...options }));
const layers = () => document.querySelectorAll('pinmark-annotator');
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Data the host holds per frame, seen from outside: sizes of its `Map`s keyed by frame id. */
let live: Set<string>;
let urls: Set<string>;
beforeEach(() => {
  // A hook that timed out would leave its spies behind, and these would wrap themselves.
  vi.restoreAllMocks();
  live = new Set();
  urls = new Set();
  const { set, delete: remove } = Map.prototype;
  vi.spyOn(Map.prototype, 'set').mockImplementation(function (this: Map<unknown, unknown>, key, value) {
    if (typeof key === 'string' && key.startsWith('frame-')) live.add(key);
    return set.call(this, key, value);
  });
  vi.spyOn(Map.prototype, 'delete').mockImplementation(function (this: Map<unknown, unknown>, key) {
    if (typeof key === 'string') live.delete(key);
    return remove.call(this, key);
  });
  let count = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:test/${++count}`;
    urls.add(url);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void urls.delete(url));
});
afterEach(async () => {
  vi.useRealTimers();
  await annotator.destroy();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('leaving while opening', () => {
  it('close and destroy while a draft loads both free the frame', async () => {
    for (const how of ['close', 'destroy'] as const) {
      const draft = deferred<null>();
      const { open } = create({ plugins: [capturing(), output, storage(() => draft.promise)] });
      const opened = open();
      await vi.waitFor(() => expect(live.size, how).toBe(1));
      await annotator[how]();
      draft.resolve(null);
      await opened;
      expect(live.size, how).toBe(0);
      expect(layers(), how).toHaveLength(0);
      await annotator.destroy();
    }
  });

  it('frees a frame that arrives in the same moment as close', async () => {
    const plugin = capturing();
    const { open, close } = create({ plugins: [plugin, output] });
    const shot = deferred<{ frame: AnnotationFrame }>();
    plugin.capture.mockImplementation(() => shot.promise);
    const opened = open();
    await flush();
    shot.resolve({ frame: makeFrame() });
    // Lands between the host taking the frame and `open` continuing.
    for (let i = 0; i < 12 && live.size === 0; i++) await Promise.resolve();
    expect(live.size).toBe(1);
    close();
    await opened;
    expect(live.size).toBe(0);
  });

  it('frees the frame when opening fails after the capture', async () => {
    const environment = () => {
      throw new Error('broken host');
    };
    const onError = vi.fn();
    await create({ environment, onError }).open();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(live.size).toBe(0);
  });

  it('replaces the image: the first run leaves nothing behind and cannot touch the second', async () => {
    const drafts = [deferred<null>(), deferred<null>()];
    let load = 0;
    const { open, close, isActive } = create({
      plugins: [capturing(), output, storage(() => drafts[load++]!.promise)],
    });
    const first = open(new Blob(['a'], { type: 'image/png' }));
    await vi.waitFor(() => expect(live.size).toBe(1));
    const [old] = live;
    close();
    const second = open(new Blob(['b'], { type: 'image/png' }));
    await vi.waitFor(() => expect(live.size).toBe(1));
    drafts[1]!.resolve(null);
    await second;
    drafts[0]!.resolve(null);
    await first;
    expect(live.has(old!)).toBe(false);
    expect(live.size).toBe(1);
    expect(layers()).toHaveLength(1);
    expect(isActive()).toBe(true);
    close();
    expect(live.size).toBe(0);
    expect(urls.size).toBe(0);
  });

  it('shows no progress view when the user left before a slow setup finished', async () => {
    vi.useFakeTimers();
    const ready = deferred<void>();
    const slow: EnricherPlugin = {
      id: 'slow',
      kind: 'enricher',
      supports: ['sdk'],
      setup: () => ready.promise,
      enrichItem: async () => ({}),
    };
    const { open, close } = create({ plugins: [slow, capturing(), output] });
    const opened = open();
    await vi.advanceTimersByTimeAsync(50);
    close();
    await vi.advanceTimersByTimeAsync(500);
    expect(layers()).toHaveLength(0);
    ready.resolve();
    await opened;
    expect(layers()).toHaveLength(0);
  });
});

describe('opening an image file', () => {
  const file = () => new File([new Uint8Array([1, 2, 3])], 'bob@corp.com.jpg', { type: 'image/jpeg' });

  it('hands the capture plugin an element with the same bytes and type, without the name', async () => {
    const plugin = capturing();
    await create({ plugins: [plugin, output] }).open(file());
    const target = plugin.capture.mock.calls[0]![0];
    if (!isMediaTarget(target)) throw new Error('Expected an image element and its blob');
    expect(target.element.tagName).toBe('IMG');
    expect(target.element.src).toMatch(/^blob:/);
    expect(target.blob.type).toBe('image/jpeg');
    expect([...new Uint8Array(await target.blob.arrayBuffer())]).toEqual([1, 2, 3]);
    expect('name' in target.blob).toBe(false);
    expect(urls.size).toBe(0);
  });

  it('explains a file that is not an image and frees its URL', async () => {
    const plugin = capturing(async () => {
      throw new Error('The media failed to load');
    });
    await create({ plugins: [plugin, output] }).open(file());
    const root = layers()[0]!.shadowRoot!;
    expect(root.querySelector('.notice')!.textContent).toContain('could not be opened as an image');
    expect(urls.size).toBe(0);
  });
});

describe('pasting into the page', () => {
  const transfer = (...files: File[]) => {
    const data = new DataTransfer();
    files.forEach((entry) => data.items.add(entry));
    return data;
  };
  const png = new File(['x'], 'a.png', { type: 'image/png' });
  const note = new File(['x'], 'a.txt', { type: 'text/plain' });
  function paste(target: EventTarget, data: DataTransfer | null): ClipboardEvent {
    const event = new ClipboardEvent('paste', { bubbles: true, composed: true, cancelable: true, clipboardData: data });
    target.dispatchEvent(event);
    return event;
  }

  it('extracts pasted images, stays off by default, and ignores text fields or non-images when enabled', async () => {
    expect(imageFromDataTransfer(transfer(note, png))?.name).toBe('a.png');
    expect(imageFromDataTransfer(transfer(note))).toBeNull();
    expect(imageFromDataTransfer(null)).toBeNull();
    const clipEvent = new ClipboardEvent('paste', { clipboardData: transfer(png) });
    expect(imageFromClipboardEvent(clipEvent)?.type).toBe('image/png');

    create();
    expect(paste(document.body, transfer(png)).defaultPrevented).toBe(false);
    await flush();
    expect(annotator.isActive()).toBe(false);
    await annotator.destroy();

    const plugin = capturing();
    create({ openOnPaste: true, plugins: [plugin, output] });
    const input = document.body.appendChild(document.createElement('input'));
    expect(paste(input, transfer(png)).defaultPrevented).toBe(false);
    expect(paste(document.body, transfer(note)).defaultPrevented).toBe(false);
    expect(annotator.isActive()).toBe(false);
    expect(paste(document.body, transfer(png)).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(layers()).toHaveLength(1));
    // Open: the layer decides about images now.
    paste(document.body, transfer(png));
    expect(plugin.capture).toHaveBeenCalledTimes(1);
    await annotator.destroy();
    expect(paste(document.body, transfer(png)).defaultPrevented).toBe(false);
  });
});
