import type {
  AnnotationFrame,
  AnnotationSession,
  AnnotatorPlugin,
  ImageCompositor,
  OutputPayload,
  OutputPlugin,
  PluginHost,
  StoragePlugin,
} from '@ua/core';
import { attachmentsOf, createPluginHost, MAX_ATTACHMENT_BYTES, validateSession } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnnotatorHandle, MountAnnotatorOptions } from './index.js';
import { mountAnnotator } from './index.js';
import { namesOnly } from './transfer.js';

const HEADERS: Record<string, readonly number[]> = {
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/gif': [...'GIF89a'].map((ch) => ch.charCodeAt(0)),
};
const HEAD = 8;
const png = (name = 'a.png', text = name) =>
  new File([new Uint8Array(HEADERS['image/png']!), text], name, { type: 'image/png' });
const textIn = (blob: Blob) => blob.slice(HEAD).text();
const sized = (size: number, type = 'image/png', content = type) => {
  const bytes = new Uint8Array(size);
  bytes.set(HEADERS[content]!);
  return new File([bytes], 'big', { type });
};

const compositor: ImageCompositor = {
  redact: async () => new Blob(['p'], { type: 'image/png' }),
  annotate: async () => new Blob(['p'], { type: 'image/png' }),
  crop: async () => new Blob(['p'], { type: 'image/png' }),
};
const deliver = vi.fn(async (_payload: OutputPayload) => undefined);
const output = (id: string, outgoing?: OutputPlugin['outgoing']): OutputPlugin => ({
  id,
  kind: 'output',
  label: id,
  supports: ['sdk'],
  format: async (session, _o, { text, images, attachments }) => ({
    kind: 'bundle',
    text: text.formatAnnotatedMarkdown(session),
    annotatedPng: await images.annotated(),
    attachments: [...attachments],
  }),
  ...(outgoing && { outgoing }),
  deliver,
});

let handle: AnnotatorHandle;
let host: PluginHost;
let root: ShadowRoot;
/** Live object URLs. */
let urls: Set<string>;
/** Decoding is under control of the test: `null` decodes at once. */
let decoding: Array<{ resolve(): void; reject(error: Error): void }> | null;

async function mount(options: Partial<MountAnnotatorOptions> = {}, plugins: AnnotatorPlugin[] = []) {
  host = createPluginHost({
    host: 'sdk',
    plugins: [output('image-edit-prompt'), output('ai-clipboard-som'), ...plugins],
    compositor,
  });
  await host.setup();
  handle = mountAnnotator(document.body, {
    host: 'sdk',
    language: 'en',
    frame: {
      id: 'frame-1',
      surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600 },
      asset: { kind: 'blob', blob: png(), mime: 'image/png', source: 'original-media' },
      redactionMasks: [],
    },
    pluginHost: host,
    ...options,
  });
  root = document.querySelector('pinmark-annotator')!.shadowRoot!;
  root.querySelector('.media img')?.dispatchEvent(new Event('load'));
}

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector);
const all = (selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
const byLabel = (label: string) => $<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const byText = (text: string) => all('button').find((b) => b.textContent === text)!;
/** Not the one that is fading out. */
const field = () => $<HTMLTextAreaElement>('.composer:not([inert]) textarea')!;
const thumbs = () => all('.composer:not([inert]) .thumb');
const note = () => {
  const el = $('.composer:not([inert]) .tray-note')!;
  return el.hidden ? null : el.textContent;
};
const session = (): AnnotationSession => handle.getSession();
const texts = (index = 0) => {
  const s = session();
  return Promise.all(attachmentsOf(s, s.items[index]!).map(({ blob }) => textIn(blob)));
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function pin(x = 500, y = 300): void {
  for (const type of ['pointerdown', 'pointerup']) {
    $('.surface')!.dispatchEvent(
      new PointerEvent(type, { clientX: x, clientY: y, button: 0, isPrimary: true, pointerId: 1, bubbles: true, composed: true }),
    );
  }
}
function key(target: EventTarget, name: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, composed: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}
const mod = (name: string, init: KeyboardEventInit = {}) =>
  key(root.activeElement ?? $('.surface')!, name, { metaKey: true, ...init });
function type(text: string, inputType = 'insertText'): void {
  field().value = text;
  field().dispatchEvent(new InputEvent('input', { inputType }));
}
/** What the browser does after an undo key that was left to it. */
const travelled = (inputType: 'historyUndo' | 'historyRedo', text: string) => type(text, inputType);
function transfer(files: File[], text?: string): DataTransfer {
  const data = new DataTransfer();
  files.forEach((file) => data.items.add(file));
  if (text !== undefined) data.setData('text/plain', text);
  return data;
}
function paste(files: File[], text?: string, target: EventTarget = root.activeElement ?? $('.surface')!) {
  const clipboardData = transfer(files, text);
  const event = new ClipboardEvent('paste', { bubbles: true, composed: true, cancelable: true, clipboardData });
  target.dispatchEvent(event);
  return event;
}
function drop(target: EventTarget, files: File[], x = 500, y = 300): Event {
  const event = new MouseEvent('drop', { bubbles: true, composed: true, cancelable: true, clientX: x, clientY: y });
  const data = transfer(files);
  // happy-dom leaves this list empty for files, browsers do not.
  Object.defineProperty(data, 'types', { value: ['Files'] });
  Object.defineProperty(event, 'dataTransfer', { value: data });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  urls = new Set();
  decoding = null;
  deliver.mockClear();
  let count = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:test/${++count}`;
    urls.add(url);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void urls.delete(url));
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(() =>
    decoding === null
      ? Promise.resolve()
      : new Promise((resolve, reject) => decoding!.push({ resolve, reject })),
  );
});
afterEach(async () => {
  handle.destroy();
  await host.dispose();
  expect(urls.size).toBe(0);
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('pasting into the comment', () => {
  it('leaves plain text to the browser', async () => {
    await mount();
    pin();
    expect(paste([], 'just text').defaultPrevented).toBe(false);
    expect($('.thumbs')!.hidden).toBe(true);
    expect($('.thumbs')!.children).toHaveLength(0);
  });

  it('attaches an image, enables saving without text, and saves bytes without the name', async () => {
    await mount();
    pin();
    expect(byLabel('Save annotation').disabled).toBe(true);
    expect(paste([png('bob@corp.com.png', 'QUILT')]).defaultPrevented).toBe(true);
    // Before anything is decoded.
    expect(thumbs()).toHaveLength(1);
    await flush();
    expect(thumbs()[0]!.dataset.state).toBe('ready');
    key(field(), 'Enter');
    expect(await texts()).toEqual(['QUILT']);
    expect(session().items[0]!.comment).toBe('');
    const [asset] = attachmentsOf(session(), session().items[0]!);
    expect('name' in asset!.blob).toBe(false);
    expect(validateSession(session())).toBe(session());
  });

  it('keeps both when text and an image arrive together', async () => {
    await mount();
    pin();
    expect(paste([png()], 'cells as text').defaultPrevented).toBe(false);
    expect(thumbs()).toHaveLength(1);
  });

  it('does not type the name of a copied file into the comment', async () => {
    await mount();
    pin();
    expect(paste([png('bob@corp.com.png')], 'bob@corp.com.png').defaultPrevented).toBe(true);
    expect(namesOnly('/Users/bob/a.png\n', [png()])).toBe(true);
    expect(namesOnly('make it like a.png', [png()])).toBe(false);
  });

  it('refuses other files with a reason', async () => {
    await mount();
    pin();
    paste([new File(['x'], 'a.pdf', { type: 'application/pdf' })]);
    expect(note()).toBe('“a.pdf” is not an image that can be attached. Use PNG, JPEG, WEBP or GIF.');
    expect($('.thumbs')!.hidden).toBe(true);
    paste([new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' }), png()]);
    expect(thumbs()).toHaveLength(1);
    expect(note()).toBe('“a.svg” is not an image that can be attached. Use PNG, JPEG, WEBP or GIF.');
    paste([png()]);
    expect(note()).toBeNull();
  });

  it('takes four images and says why the fifth is refused', async () => {
    await mount();
    pin();
    paste([png('1'), png('2'), png('3')]);
    paste([png('4'), png('5')]);
    expect(thumbs()).toHaveLength(4);
    expect(note()).toContain('Up to 4 images');
    await flush();
    key(field(), 'Enter');
    expect(await texts()).toEqual(['1', '2', '3', '4']);
  });

  it('says so when an image cannot be read, and keeps the text', async () => {
    decoding = [];
    await mount();
    pin();
    type('typed');
    paste([png()]);
    decoding[0]!.reject(new Error('broken'));
    await flush();
    expect(thumbs()).toHaveLength(0);
    expect(note()).toContain('could not be read');
    expect(field().value).toBe('typed');
    // The step is gone as well, so undo is about the text again.
    expect(mod('z').defaultPrevented).toBe(false);
  });

  it('does not submit while an input method is composing', async () => {
    await mount();
    pin();
    type('ni');
    field().dispatchEvent(new CompositionEvent('compositionstart'));
    paste([png()]);
    await flush();
    key(field(), 'Enter');
    key(field(), 'Enter', { metaKey: true, isComposing: true });
    expect(session().items).toHaveLength(0);
    expect($('.preview')).toBeNull();
    field().dispatchEvent(new CompositionEvent('compositionend'));
    await flush();
    key(field(), 'Enter');
    expect(await texts()).toEqual(['a.png']);
  });
});

describe('oversized images', () => {
  const original = HTMLCanvasElement.prototype.getContext;
  afterEach(() => void Object.assign(HTMLCanvasElement.prototype, { getContext: original }));

  const canvasGives = (bytes: number) => {
    const context = { fillRect: vi.fn(), drawImage: vi.fn(), fillStyle: '' };
    Object.assign(HTMLCanvasElement.prototype, { getContext: () => context });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, mime) =>
      done(sized(bytes, mime)),
    );
    return context;
  };

  it('attaches a smaller JPEG on white and says so', async () => {
    const context = canvasGives(5);
    await mount();
    pin();
    paste([sized(MAX_ATTACHMENT_BYTES + 1)]);
    await flush();
    expect(note()).toBe('Attached as a smaller copy: 10 MB is now 0 MB.');
    expect(context.fillStyle).toBe('#ffffff');
    expect(context.fillRect.mock.invocationCallOrder[0]).toBeLessThan(
      context.drawImage.mock.invocationCallOrder[0]!,
    );
    key(field(), 'Enter');
    const [asset] = attachmentsOf(session(), session().items[0]!);
    expect(asset).toMatchObject({ mime: 'image/jpeg', byteLength: 5 });
  });

  it('names every image that is left out, a line for each reason', async () => {
    decoding = [];
    await mount();
    pin();
    const long = `${'holiday-'.repeat(8)}07.png`;
    paste([png('image.png'), png('sofa.png'), png('image.png'), png(long), png('fifth.png'), new File([''], 'a.pdf')]);
    expect(thumbs()).toHaveLength(4);
    decoding[0]!.reject(new Error());
    decoding[1]!.reject(new Error());
    decoding[3]!.reject(new Error());
    await flush();
    const lines = [...$('.tray-note')!.children].map((line) => line.textContent);
    expect(lines).toEqual([
      '“a.pdf” is not an image that can be attached. Use PNG, JPEG, WEBP or GIF.',
      'Up to 4 images per annotation: “fifth.png” was left out. Remove one to add another.',
      'Image 1, “sofa.png” and “holiday-holiday…-holiday-07.png” could not be read. Add other images.',
    ]);
    // Only on the screen.
    decoding[2]!.resolve();
    await flush();
    key(field(), 'Enter');
    expect(JSON.stringify(session())).not.toContain('sofa');
  });

  it('leaves an image of exactly the limit alone', async () => {
    canvasGives(5);
    await mount();
    pin();
    paste([sized(MAX_ATTACHMENT_BYTES)]);
    await flush();
    expect(note()).toBeNull();
    key(field(), 'Enter');
    const [asset] = attachmentsOf(session(), session().items[0]!);
    expect(asset).toMatchObject({ mime: 'image/png', byteLength: MAX_ATTACHMENT_BYTES });
  });

  it('refuses a GIF, whose animation would be lost, and an image that stays too large', async () => {
    canvasGives(MAX_ATTACHMENT_BYTES + 1);
    await mount();
    pin();
    for (const mime of ['image/gif', 'image/png']) {
      paste([sized(MAX_ATTACHMENT_BYTES + 1, mime)]);
      await flush();
      expect(note()).toBe('“big” is larger than 10 MB. Add a smaller copy.');
      expect(thumbs()).toHaveLength(0);
    }
  });
});

it('corrects the type of a renamed file instead of refusing it', async () => {
  await mount();
  pin();
  paste([sized(20, 'image/png', 'image/jpeg')]);
  await flush();
  expect(note()).toBeNull();
  key(field(), 'Enter');
  const [asset] = attachmentsOf(session(), session().items[0]!);
  expect(asset).toMatchObject({ mime: 'image/jpeg', byteLength: 20 });
});

describe('other ways to add and remove', () => {
  it('has a labelled button that opens the file dialog', async () => {
    await mount();
    pin();
    const picker = $<HTMLInputElement>('input[type=file]')!;
    expect(picker.accept).toBe('image/*');
    const click = vi.spyOn(picker, 'click').mockImplementation(() => undefined);
    byLabel('Attach reference image').click();
    expect(click).toHaveBeenCalledTimes(1);
    Object.defineProperty(picker, 'files', { value: [png()] });
    picker.dispatchEvent(new Event('change'));
    expect(thumbs()).toHaveLength(1);
    expect(root.activeElement).toBe(field());
  });

  it('takes files dropped on the comment', async () => {
    await mount();
    pin();
    expect(drop($('.composer')!, [png()]).defaultPrevented).toBe(true);
    expect(thumbs()).toHaveLength(1);
    expect(all('.pin')).toHaveLength(1);
  });

  it('turns a file dropped on the picture into a pin at that place', async () => {
    await mount();
    expect(drop($('.surface')!, [png()]).defaultPrevented).toBe(true);
    expect(all('.pin')).toHaveLength(1);
    expect(thumbs()).toHaveLength(1);
    expect($('.held')).toBeNull();
  });

  it('removes one image, frees its URL and renumbers the others', async () => {
    await mount();
    pin();
    paste([png('1'), png('2')]);
    await flush();
    const url = thumbs()[0]!.querySelector('img')!.src;
    expect(urls.has(url)).toBe(true);
    byLabel('Remove reference image 1').click();
    expect(urls.has(url)).toBe(false);
    expect(thumbs()).toHaveLength(1);
    expect(byLabel('Remove reference image 1')).not.toBeNull();
    expect(byLabel('Remove reference image 2')).toBeNull();
    expect(root.activeElement).toBe(field());
    key(field(), 'Enter');
    expect(await texts()).toEqual(['2']);
  });

  it('shows what a saved pin carries, on the pin and when it is opened again', async () => {
    await mount();
    pin();
    type('like this');
    paste([png('1'), png('2')]);
    await flush();
    key(field(), 'Enter');
    expect($('.pin-note')!.textContent).toBe('like this2 images');
    expect($('.pin')!.getAttribute('aria-label')).toBe('Annotation 1: like this, 2 images attached');
    $('.pin')!.click();
    expect(thumbs().map((el) => el.dataset.state)).toEqual(['ready', 'ready']);
    const { revision } = session().items[0]!;
    key(field(), 'Enter');
    expect(session().items[0]!.revision).toBe(revision);
    $('.pin')!.click();
    byLabel('Remove reference image 1').click();
    byLabel('Remove reference image 1').click();
    key(field(), 'Enter');
    expect(session().assets).toEqual({});
    expect($('.pin-images')).toBeNull();
    expect(session().items[0]!.revision).toBe(revision + 1);
  });
});

describe('leaving before an image is decoded', () => {
  it('saves at once and adds the image to the newest session when it is ready', async () => {
    decoding = [];
    const enrichItem = vi.fn(async () => ({ extras: { slow: {} } }));
    const onSessionChange = vi.fn();
    await mount({ onSessionChange }, [
      { id: 'slow', kind: 'enricher', supports: ['sdk'], enrichItem },
    ]);
    pin();
    type('first');
    paste([png('1'), png('2')]);
    // The user goes on, and the images finish in the wrong order.
    pin(600, 200);
    expect(session().items[0]).toMatchObject({ comment: 'first' });
    expect(session().assets).toEqual({});
    type('second');
    key(field(), 'Enter');
    decoding[1]!.resolve();
    await flush();
    expect(session().assets).toEqual({});
    decoding[0]!.resolve();
    await flush();
    expect(session().items.map(({ comment }) => comment)).toEqual(['first', 'second']);
    expect(await texts(0)).toEqual(['1', '2']);
    expect(session().items[0]!.enrichment.extras).toEqual({ slow: {} });
    // Every published state was whole: no image without its annotation, no dangling id.
    for (const [state] of onSessionChange.mock.calls) expect(validateSession(state)).toBe(state);
    // One step takes back the annotation with its late images.
    mod('z');
    mod('z');
    expect(session().items).toEqual([]);
    expect(session().assets).toEqual({});
  });

  it('waits for the image when the note is saved, and saves both', async () => {
    decoding = [];
    await mount();
    pin();
    type('both');
    paste([png('late')]);
    key(field(), 'Enter');
    const save = $<HTMLButtonElement>('.composer-submit')!;
    expect(save.getAttribute('aria-busy')).toBe('true');
    expect(save.title).toBe('Saves as soon as the image is ready');
    expect(session().items).toHaveLength(0);
    decoding[0]!.resolve();
    await flush();
    expect(session().items).toHaveLength(1);
    expect(await texts()).toEqual(['late']);
  });

  it('does not save without the image when it fails or when typing goes on', async () => {
    decoding = [];
    await mount();
    pin();
    type('both');
    paste([png()]);
    key(field(), 'Enter');
    decoding[0]!.reject(new Error('broken'));
    await flush();
    expect(session().items).toHaveLength(0);
    expect(note()).toContain('could not be read');
    paste([png()]);
    key(field(), 'Enter');
    type('both, and more');
    decoding[1]!.resolve();
    await flush();
    expect(session().items).toHaveLength(0);
    key(field(), 'Enter');
    expect(session().items[0]!.comment).toBe('both, and more');
  });

  it('forgets the image when the comment is cancelled', async () => {
    decoding = [];
    await mount();
    pin();
    paste([png()]);
    key(field(), 'Escape');
    decoding[0]!.resolve();
    await flush();
    expect(session().items).toEqual([]);
    expect(session().assets).toEqual({});
    expect(all('.pin')).toHaveLength(0);
  });

  it('keeps the image of a discarded note while it can come back, and frees it afterwards', async () => {
    await mount();
    pin();
    paste([png(), png()]);
    await flush();
    const open = urls.size;
    key(field(), 'Escape');
    expect(urls.size).toBe(open);
    key(root.activeElement!, 'z', { metaKey: true });
    expect(thumbs()).toHaveLength(2);
    expect(urls.size).toBe(open);
    key(field(), 'Escape');
    key(root.activeElement!, 'Escape');
    expect(urls.size).toBe(open - 2);
  });

  it('drops the image when its annotation is deleted meanwhile', async () => {
    decoding = [];
    await mount();
    pin();
    paste([png()]);
    pin(600, 200);
    key(field(), 'Escape');
    key($('.pin')!, 'Delete');
    decoding[0]!.resolve();
    await flush();
    expect(session()).toMatchObject({ items: [], assets: {} });
  });

  it('names the annotation when the image fails after saving', async () => {
    decoding = [];
    await mount();
    pin();
    type('kept');
    paste([png()]);
    pin(600, 200);
    decoding[0]!.reject(new Error('broken'));
    await flush();
    expect($('.notice')!.textContent).toContain('annotation 1 could not be read');
    expect(session().items[0]!.comment).toBe('kept');
  });

  it('keeps the preview waiting for it', async () => {
    decoding = [];
    await mount();
    pin();
    paste([png('late')]);
    byText('Send').click();
    pin(600, 200);
    key(field(), 'Escape');
    mod('Enter');
    await flush();
    expect($('.preview')).not.toBeNull();
    expect(byText('Send now').disabled).toBe(true);
    decoding[0]!.resolve();
    decoding = null;
    await flush();
    await flush();
    expect(byText('Send now').disabled).toBe(false);
    mod('Enter');
    expect(deliver.mock.calls[0]![0]).toMatchObject({ attachments: [{ filename: 'ref-1-1.png' }] });
  });
});

describe('pasting without an open comment', () => {
  it('holds the image for the annotation that is opened next', async () => {
    await mount();
    expect($('.keys')!.hidden).toBe(false);
    paste([png('1')]);
    paste([png('2')]);
    expect(all('.held img')).toHaveLength(2);
    pin();
    expect(thumbs()).toHaveLength(2);
    expect($('.held')).toBeNull();
    expect($('.keys')!.hidden).toBe(false);
    await flush();
    key(field(), 'Enter');
    // Still true, and the bar keeps its width.
    expect($('.keys')!.hidden).toBe(false);
  });

  it('is dropped by Escape before anything else closes', async () => {
    const onClose = vi.fn();
    await mount({ onClose });
    paste([png()]);
    key(window, 'Escape');
    expect($('.held')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('explains content that is not an image', async () => {
    await mount();
    paste([new File(['x'], 'a.pdf', { type: 'application/pdf' })]);
    expect($('.notice')!.textContent).toContain('not an image that can be attached');
    expect($('.held')).toBeNull();
  });

  it('does not take a paste from the comment or, inline, from the page', async () => {
    const target = document.body.appendChild(document.createElement('div'));
    target.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    await mount({ layout: 'inline', target });
    const onPage = paste([png()], undefined, document.body);
    expect(onPage.defaultPrevented).toBe(false);
    expect($('.held')).toBeNull();
    pin(400, 300);
    paste([png()]);
    expect(thumbs()).toHaveLength(1);
  }, 1000);
});

describe('undo and redo', () => {
  it('takes back pins with their images and removals one by one', async () => {
    await mount();
    pin();
    type('one');
    key(field(), 'Enter');
    pin(600, 200);
    type('two');
    paste([png()]);
    await flush();
    key(field(), 'Enter');
    key(all('.pin')[0]!, 'Backspace');
    const comments = () => session().items.map(({ comment }) => comment);
    expect(comments()).toEqual(['two']);
    mod('z');
    expect(comments()).toEqual(['one', 'two']);
    mod('z');
    expect(comments()).toEqual(['one']);
    expect(session().assets).toEqual({});
    mod('Z', { shiftKey: true });
    expect(comments()).toEqual(['one', 'two']);
    expect(await texts(1)).toEqual(['a.png']);
    mod('z');
    mod('z');
    expect(comments()).toEqual([]);
    expect(mod('z').defaultPrevented).toBe(true);
  });

  it('takes back a black area that was drawn, and one that was removed', async () => {
    await mount();
    const masks = () => session().frames[0]!.redactionMasks.length;
    byLabel('Black out an area').click();
    const at = { button: 0, isPrimary: true, pointerId: 1, bubbles: true, composed: true };
    for (const [type, x, y] of [
      ['pointerdown', 400, 250],
      ['pointermove', 500, 350],
      ['pointerup', 500, 350],
    ] as const) {
      $('.surface')!.dispatchEvent(new PointerEvent(type, { ...at, clientX: x, clientY: y }));
    }
    expect(masks()).toBe(1);
    mod('z');
    expect(masks()).toBe(0);
    mod('Z', { shiftKey: true });
    expect(masks()).toBe(1);
    byLabel('Remove black area 1').click();
    expect(masks()).toBe(0);
    mod('z');
    expect(masks()).toBe(1);
  });

  it('goes back at least 20 steps', async () => {
    await mount();
    for (let i = 0; i < 25; i++) {
      pin(300 + i * 10, 300);
      type(`n${i}`);
      key(field(), 'Enter');
    }
    for (let i = 0; i < 25; i++) mod('z');
    expect(session().items).toEqual([]);
  });

  it('orders images and typing inside a comment', async () => {
    await mount();
    pin();
    paste([png('1')]);
    byLabel('Remove reference image 1').click();
    mod('z');
    expect(thumbs()).toHaveLength(1);
    type('typed after');
    // The browser takes back typing itself.
    expect(mod('z').defaultPrevented).toBe(false);
    expect(thumbs()).toHaveLength(1);
    travelled('historyUndo', '');
    expect(mod('z').defaultPrevented).toBe(true);
    expect(thumbs()).toHaveLength(0);
    mod('Z', { shiftKey: true });
    expect(thumbs()).toHaveLength(1);
    expect(mod('Z', { shiftKey: true }).defaultPrevented).toBe(false);
  });

  it('stays inside an open note, whatever is left to take back there', async () => {
    await mount();
    for (const x of [400, 450]) {
      pin(x);
      type(`at ${x}`);
      key(field(), 'Enter');
    }
    pin(600);
    for (let i = 0; i < 5; i += 1) expect(mod('z').defaultPrevented).toBe(true);
    expect(field()).not.toBeNull();
    expect(session().items).toHaveLength(2);
    // The note is open, but the focus is on the picture.
    $('.surface')!.focus();
    expect(mod('z').defaultPrevented).toBe(true);
    expect(session().items).toHaveLength(2);
  });

  it('takes text and images of one paste back together', async () => {
    await mount();
    pin();
    paste([png()], 'cells');
    type('cells', 'insertFromPaste');
    expect(mod('z').defaultPrevented).toBe(false);
    travelled('historyUndo', '');
    expect(thumbs()).toHaveLength(0);
    expect(mod('Z', { shiftKey: true }).defaultPrevented).toBe(false);
    expect(thumbs()).toHaveLength(1);
    travelled('historyRedo', 'cells');
    expect(mod('z').defaultPrevented).toBe(false);
    travelled('historyUndo', '');
    expect(thumbs()).toHaveLength(0);
  });

  it('leaves the shortcuts of the page alone in the inline layout', async () => {
    const target = document.body.appendChild(document.createElement('div'));
    target.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    await mount({ layout: 'inline', target });
    expect(key(document.body, 'z', { metaKey: true }).defaultPrevented).toBe(false);
    expect(key(document.body, 'Enter', { metaKey: true }).defaultPrevented).toBe(false);
  });
});

describe('keyboard flow', () => {
  it('moves the focus to the saved pin, where Enter opens it and Shift+Tab finds it', async () => {
    await mount();
    pin();
    type('one');
    key(field(), 'Enter');
    expect(root.activeElement).toBe($('.pin'));
    // The same key press, still held down.
    expect(key($('.pin')!, 'Enter', { repeat: true }).defaultPrevented).toBe(true);
    $('.surface')!.focus();
    key($('.surface')!, 'Tab', { shiftKey: true });
    expect(root.activeElement).toBe($('.pin'));
  });

  it('sends with the shortcut twice, but not by holding it', async () => {
    await mount();
    mod('Enter');
    expect($('.notice')!.textContent).toContain('Add an annotation first');
    pin();
    type('one');
    // Inside a note the shortcut saves that note, and nothing leaves.
    mod('Enter');
    await flush();
    expect(session().items).toHaveLength(1);
    expect($('.preview')).toBeNull();
    mod('Enter');
    await flush();
    await flush();
    expect(byText('Send now').disabled).toBe(false);
    mod('Enter', { repeat: true });
    expect(deliver).not.toHaveBeenCalled();
    mod('Enter');
    expect(deliver).toHaveBeenCalledTimes(1);
  });
});

describe('what leaves', () => {
  const annotate = async () => {
    pin();
    type('like this');
    paste([png('bob@corp.com.png', 'QUILT')]);
    await flush();
    key(field(), 'Enter');
  };

  it('previews the very images that are delivered, under the names in the text', async () => {
    const shown = vi.mocked(URL.createObjectURL);
    await mount();
    await annotate();
    shown.mockClear();
    byText('Send').click();
    await flush();
    await flush();
    expect(all('.references figcaption').map((el) => el.textContent)).toEqual(['ref-1-1.png']);
    expect($('.payload pre')!.textContent).toContain('- Reference image: ref-1-1.png');
    byText('Send now').click();
    const payload = deliver.mock.calls[0]![0];
    const sent = payload.kind === 'bundle' ? payload.attachments![0]!.blob : null;
    expect(shown.mock.calls.map(([blob]) => blob)).toContain(sent);
    expect(await textIn(sent!)).toBe('QUILT');
  });

  it('says when an output leaves the reference images behind', async () => {
    const pictureOnly = output('picture', (payload) =>
      payload.kind === 'bundle' ? { kind: 'bundle', text: '', annotatedPng: payload.annotatedPng } : payload,
    );
    await mount({ outputs: { send: 'picture' } }, [pictureOnly]);
    await annotate();
    byText('Send').click();
    await flush();
    await flush();
    expect(all('.references')).toHaveLength(0);
    expect($('.left-out')!.textContent).toContain('reference images are not sent');
  });

  it('downloads them with the numbered image, and the menu says that copying does not', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    vi.stubGlobal('ClipboardItem', class {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async () => undefined } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mount();
    pin();
    paste([png()]);
    await vi.advanceTimersByTimeAsync(0);
    key(field(), 'Enter');
    byLabel('Export').click();
    expect($('.menu-note')!.textContent).toContain('Copying leaves your reference images out');
    byText('Download image, copy Markdown').click();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(click.mock.contexts.map((link) => link instanceof HTMLAnchorElement && link.download)).toEqual([
      expect.stringMatching(/^pinmark-annotated-.*\.png$/),
      'ref-1-1.png',
    ]);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});

describe('parts of the page that could not be checked', () => {
  const LINE = 'Part of this page could not be checked for sensitive fields.';
  const frameWith = (uninspectableRects?: AnnotationFrame['uninspectableRects']): AnnotationFrame => ({
    id: 'frame-1',
    surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600 },
    asset: { kind: 'blob', blob: png(), mime: 'image/png', source: 'browser-screenshot' },
    redactionMasks: [],
    ...(uninspectableRects && { uninspectableRects }),
  });
  const area = { x: 10, y: 10, w: 20, h: 20 };
  const annotate = () => {
    pin();
    type('one');
    key(field(), 'Enter');
  };
  const tool = () => byLabel('Black out an area').getAttribute('aria-pressed');

  it('says so in the preview before it can be sent, and opens the tool', async () => {
    await mount({ frame: frameWith([area]) });
    annotate();
    byText('Send').click();
    expect($('.preview .unchecked p')!.textContent).toBe(LINE);
    expect(byText('Send now').disabled).toBe(true);
    await flush();
    await flush();
    // A line, not a barrier.
    expect(byText('Send now').disabled).toBe(false);
    $('.preview .unchecked button')!.click();
    expect($('.preview')).toBeNull();
    expect(tool()).toBe('true');
    expect(deliver).not.toHaveBeenCalled();
  });

  it('says so above the exports, which have no preview', async () => {
    await mount({ frame: frameWith([area]) });
    annotate();
    byLabel('Export').click();
    const menu = $('.menu')!;
    expect(menu.firstElementChild!.textContent).toContain(LINE);
    for (const label of ['Copy text', 'Copy numbered image', 'Download image, copy Markdown']) {
      expect(byText(label).closest('.menu')).toBe(menu);
    }
    expect(root.activeElement!.textContent).toBe('Copy text');
    const redact = $('.menu-warning button')!;
    key(root.activeElement!, 'Home');
    expect(root.activeElement).toBe(redact);
    redact.click();
    expect($('.menu')).toBeNull();
    expect(tool()).toBe('true');
  });

  it.each([['an empty list', []], ['no list', undefined]] as const)('shows nothing for %s', async (_name, rects) => {
    await mount({ frame: frameWith(rects && [...rects]) });
    annotate();
    byLabel('Export').click();
    expect($('.menu-warning')).toBeNull();
    byText('Send').click();
    await flush();
    await flush();
    expect($('.preview')).not.toBeNull();
    expect($('.unchecked')).toBeNull();
    expect(root.textContent).not.toContain('could not be checked');
  });
});

describe('a reference image that shows what was blacked out', () => {
  const TEXT =
    'A reference image is the same picture that you blacked out. Remove it from annotation 1, then try again.';
  const maskedFrame = (): AnnotationFrame => ({
    id: 'frame-1',
    surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600 },
    asset: { kind: 'blob', blob: png('page', 'PAGE'), mime: 'image/png', source: 'original-media' },
    redactionMasks: [{ x: 0, y: 0, w: 10, h: 10 }],
  });
  const attachPage = async () => {
    pin();
    paste([png('copy', 'PAGE')]);
    await flush();
    key(field(), 'Enter');
  };

  it('is not sent, and the message names the annotation', async () => {
    await mount({ frame: maskedFrame() });
    await attachPage();
    byText('Send').click();
    await flush();
    await flush();
    expect($('.problem')!.textContent).toBe(TEXT);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('is not stored either: says so once, and saves again after it was removed', async () => {
    const saveDraft = vi.fn(async (_session: AnnotationSession) => undefined);
    const storage: StoragePlugin = {
      id: 'mem',
      kind: 'storage',
      supports: ['sdk'],
      saveDraft,
      loadDraft: async () => null,
      clearDraft: async () => undefined,
      pushHistory: async () => undefined,
      listHistory: async () => [],
      purgeExpired: async () => 0,
    };
    await mount({ frame: maskedFrame() }, [storage]);
    await attachPage();
    await vi.waitFor(() => expect($('.notice')!.textContent).toContain(TEXT), { timeout: 3000 });
    const shown = $('.notice');
    pin(600, 200);
    type('goes on');
    key(field(), 'Enter');
    const tries = vi.spyOn(host, 'saveDraft');
    await vi.waitFor(() => expect(tries).toHaveBeenCalled(), { timeout: 3000 });
    await flush();
    expect($('.notice') === null || $('.notice') === shown).toBe(true);
    expect(saveDraft).not.toHaveBeenCalled();
    key(all('.pin')[0]!, 'Delete');
    await vi.waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(saveDraft.mock.calls[0]![0].items.map(({ comment }) => comment)).toEqual(['goes on']);
  });
});
