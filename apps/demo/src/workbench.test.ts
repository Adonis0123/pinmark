import type { AnnotationFrame } from '@ua/core';
import { addItem, createSession } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchOptions } from './workbench.js';
import { createWorkbench, MAX_IMAGE_BYTES } from './workbench.js';

type Annotate = WorkbenchOptions['annotate'];

const image = (name = 'a.png', bytes = 3) =>
  new File([new Uint8Array(bytes)], name, { type: 'image/png' });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let root: HTMLElement;
let bench: ReturnType<typeof createWorkbench>;
let annotate: ReturnType<typeof vi.fn<Annotate>>;
let covered: boolean;
let decode: () => Promise<void>;
let urls: Set<string>;

const $ = (selector: string) => root.querySelector<HTMLElement>(selector);
const state = () => $('.bench')!.dataset.state;
const problem = () => $('.bench-problem')?.textContent ?? null;
const button = (label: string) =>
  [...root.querySelectorAll('button')].find((el) => el.textContent === label);

function transfer(files: File[], text?: string): DataTransfer {
  const data = new DataTransfer();
  files.forEach((file) => data.items.add(file));
  if (text !== undefined) data.setData('text/plain', text);
  return data;
}
function paste(files: File[], options: { text?: string; target?: EventTarget } = {}): ClipboardEvent {
  const clipboardData = transfer(files, options.text);
  const event = new ClipboardEvent('paste', { bubbles: true, composed: true, cancelable: true, clipboardData });
  (options.target ?? document.body).dispatchEvent(event);
  return event;
}
/** Reports that the current picture has this many annotations, like the layer does. */
function draw(count: number): void {
  const frame: AnnotationFrame = {
    id: 'f',
    surface: { kind: 'media', mediaType: 'image', naturalW: 10, naturalH: 10 },
    asset: { kind: 'blob', blob: image(), mime: 'image/png', source: 'host-callback' },
    redactionMasks: [],
  };
  let session = createSession({ scopeKey: 's', frame });
  for (let i = 0; i < count; i++) {
    session = addItem(session, { shape: { kind: 'pin', pointPct: { x: 1, y: 1 } }, comment: 'c' });
  }
  annotate.mock.lastCall![1].onSessionChange(session);
}

beforeEach(() => {
  covered = false;
  decode = () => Promise.resolve();
  urls = new Set();
  let count = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:test/${++count}`;
    urls.add(url);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void urls.delete(url));
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(() => decode());
  document.body.innerHTML = '<section id="workbench"><div class="bench"></div></section><input id="field" />';
  root = document.querySelector<HTMLElement>('#workbench')!;
  root.getBoundingClientRect = () => new DOMRect(0, 100, 800, 400);
  annotate = vi.fn<Annotate>(async () => undefined);
  bench = createWorkbench({ root, sample: '/s.png', isCovered: () => covered, annotate });
});
afterEach(() => {
  bench.destroy();
  expect(urls.size).toBe(0);
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('the five states', () => {
  it('entry: a labelled drop zone that names all three ways', () => {
    expect(state()).toBe('empty');
    const text = $('.bench-zone')!.textContent;
    for (const way of ['粘贴', '拖进来', '选择']) expect(text).toContain(way);
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);
    $('.bench-zone')!.click();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('normal: a pasted image goes straight into annotating', async () => {
    const file = image();
    expect(paste([file]).defaultPrevented).toBe(true);
    await flush();
    expect(state()).toBe('ready');
    expect(annotate).toHaveBeenCalledTimes(1);
    expect(annotate.mock.calls[0]![0]).toBe(file);
    expect($('.bench-question')).toBeNull();
  });

  it('empty content: says that the clipboard holds no image', () => {
    // Nothing is taken from the page, which may still want the text.
    expect(paste([], { text: 'words' }).defaultPrevented).toBe(false);
    expect(paste([new File(['x'], 'a.txt', { type: 'text/plain' })]).defaultPrevented).toBe(false);
    expect(problem()).toContain('剪贴板里没有图片');
    expect(state()).toBe('empty');
    expect(annotate).not.toHaveBeenCalled();
  });

  it('error: broken and oversized images leave the picture before them alone', async () => {
    paste([image('good.png')]);
    await flush();
    decode = () => Promise.reject(new Error('broken'));
    paste([image('bad.png')]);
    await flush();
    expect(problem()).toContain('打不开');
    expect(state()).toBe('ready');
    paste([image('big.png', MAX_IMAGE_BYTES + 1)]);
    expect(problem()).toContain('上限是 40 MB');
    expect(annotate).toHaveBeenCalledTimes(1);
    decode = () => Promise.resolve();
    paste([image('next.png')]);
    await flush();
    expect(problem()).toBeNull();
    expect(annotate).toHaveBeenCalledTimes(2);
  });

  it('loading: shows a placeholder at once, and the newest image wins', async () => {
    const waiting: Array<() => void> = [];
    decode = () => new Promise((resolve) => waiting.push(resolve));
    const [first, second] = [image('1.png'), image('2.png')];
    paste([first]);
    expect(state()).toBe('loading');
    expect($('.bench-loading')!.textContent).toBe('正在读取图片…');
    paste([second]);
    waiting[1]!();
    waiting[0]!();
    await flush();
    expect(annotate.mock.calls.map(([file]) => file)).toEqual([second]);
  });
});

describe('replacing the picture', () => {
  it('asks only when unsent annotations would be lost', async () => {
    paste([image('1.png')]);
    await flush();
    draw(2);
    const next = image('2.png');
    paste([next]);
    expect($('.bench-question')!.textContent).toContain('还有 2 条批注没有发送');
    expect(annotate).toHaveBeenCalledTimes(1);
    button('保留当前图')!.click();
    expect($('.bench-question')).toBeNull();
    expect(annotate).toHaveBeenCalledTimes(1);

    paste([next]);
    button('换成新图')!.click();
    await flush();
    expect(annotate.mock.lastCall![0]).toBe(next);
    // A new picture never restores the annotations of the one before.
    const scopes = annotate.mock.calls.map(([, { scopeKey }]) => scopeKey);
    expect(new Set(scopes).size).toBe(2);

    draw(1);
    annotate.mock.lastCall![1].onClose('sent');
    paste([image('3.png')]);
    await flush();
    expect(annotate).toHaveBeenCalledTimes(3);
  });

  it('continues with the same picture and the same draft', async () => {
    paste([image()]);
    await flush();
    draw(1);
    annotate.mock.lastCall![1].onClose('dismissed');
    expect($('.bench-facts')!.textContent).toContain('1 条批注还没发送');
    button('继续标注')!.click();
    const [first, second] = annotate.mock.calls;
    expect(second![0]).toBe(first![0]);
    expect(second![1].scopeKey).toBe(first![1].scopeKey);
  });
});

describe('whose paste it is', () => {
  it('leaves text fields, other scenes and a scrolled away workbench alone', () => {
    expect(paste([image()], { target: document.querySelector('#field')! }).defaultPrevented).toBe(false);
    covered = true;
    expect(paste([image()]).defaultPrevented).toBe(false);
    covered = false;
    root.getBoundingClientRect = () => new DOMRect(0, -500, 800, 400);
    expect(paste([image()]).defaultPrevented).toBe(false);
    expect(state()).toBe('empty');
  });
});
