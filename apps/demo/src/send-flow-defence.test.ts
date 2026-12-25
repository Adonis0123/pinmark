// Mounts the real annotator: a delivery cannot run twice, closing waits for the store, and an
// export that leaves annotations out keeps them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnnotatorPlugin, OutputPayload, OutputPlugin, StoragePlugin } from '@ua/core';
import { createPluginHost } from '@ua/core';
import { createAiClipboardSom } from '@ua/plugins-builtin';
import { mountAnnotator } from '@ua/ui';

const png = (text = 'png') => new Blob([text], { type: 'image/png' });
const flush = async () => { for (let i = 0; i < 80; i += 1) await Promise.resolve(); };
const wait = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await flush(); };

let handle: { destroy(): unknown; getSession(): { items: unknown[] } };
let host: ReturnType<typeof createPluginHost>;
let root: ShadowRoot;
const onClose = vi.fn();
const deliver = vi.fn(async (_p: OutputPayload, _o: { signal: AbortSignal }): Promise<unknown> => undefined);
let clipboard: string[] = [];
let writes: Array<{ type: string; land(): void }> = [];
let hold = false;
let draw: () => Promise<Blob>;

const output = (id: string, rest: Partial<OutputPlugin> = {}): OutputPlugin => ({
  id, kind: 'output', label: id, supports: ['sdk'], deliver,
  format: async (session, _o, { text, images }) => ({
    kind: 'bundle', text: text.formatAnnotatedMarkdown(session), annotatedPng: await images.annotated(),
  }),
  ...rest,
});
const copies: Partial<OutputPlugin> = {
  delivery: () => 'clipboard',
  outgoing: (p) => (p.kind === 'bundle' ? { kind: 'text', text: p.text } : p),
};
const screenshot = output('screenshot-export', {
  delivery: () => 'clipboard',
  format: async (_s, _o, { images }) => ({
    kind: 'image', filename: 'a.png',
    image: { kind: 'blob', blob: await images.crop({ x: 0, y: 0, w: 100, h: 100 }), mime: 'image/png', source: 'original-media' },
  }),
});
const webhook = output('webhook-multipart', {
  capabilities: ['network'],
  format: async () => ({ kind: 'multipart', metadata: {}, files: [] }),
});
function storage(over: Partial<StoragePlugin> = {}) {
  return {
    id: 'store', kind: 'storage', supports: ['sdk'],
    saveDraft: vi.fn(async () => undefined), loadDraft: async () => null,
    clearDraft: vi.fn(async () => undefined), pushHistory: vi.fn(async () => undefined),
    listHistory: async () => [], purgeExpired: async () => 0, ...over,
  } as StoragePlugin;
}

async function mount(plugins: AnnotatorPlugin[], options: Record<string, unknown> = {}, linked = false, canDraw = true) {
  host = createPluginHost({
    host: 'sdk', plugins,
    ...(canDraw && { compositor: { redact: () => draw(), annotate: () => draw(), crop: () => draw() } }),
  });
  await host.setup();
  handle = mountAnnotator(document.body, {
    host: 'sdk', pluginHost: host, onClose,
    frame: {
      id: 'f', redactionMasks: [], surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600 },
      asset: linked ? { kind: 'url', url: 'https://cdn.example/a.png', reason: 'cors' } : { kind: 'blob', blob: png(), mime: 'image/png', source: 'original-media' },
    },
    ...options,
  });
  root = document.querySelector('pinmark-annotator')!.shadowRoot!;
  root.querySelector('.media img')!.dispatchEvent(new Event('load'));
}
const $ = (s: string) => root.querySelector<HTMLElement>(s);
const button = (t: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === t || b.getAttribute('aria-label') === t);
const primary = () => $('.capsule .btn.primary') as HTMLButtonElement;
const key = (k: string, init: KeyboardEventInit = {}) =>
  window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
function annotate() {
  for (const t of ['pointerdown', 'pointerup'])
    $('.surface')!.dispatchEvent(new PointerEvent(t, { clientX: 500, clientY: 300, button: 0, isPrimary: true, pointerId: 1, bubbles: true, composed: true }));
  const field = root.querySelector('textarea')!;
  field.value = 'one';
  field.dispatchEvent(new Event('input'));
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }));
}
async function send() {
  primary().click(); await flush();
  (root.querySelector('.preview footer .primary') as HTMLButtonElement).click();
}

beforeEach(() => {
  vi.useFakeTimers();
  onClose.mockReset(); deliver.mockReset().mockImplementation(async () => undefined);
  clipboard = []; writes = []; hold = false; draw = async () => png('drawn');
  vi.stubGlobal('ClipboardItem', class { constructor(readonly data: Record<string, Promise<Blob>>) {} });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    write: ([item]: [{ data: Record<string, Promise<Blob>> }]) => new Promise<void>((resolve, reject) => {
      const [type, content] = Object.entries(item.data)[0]!;
      Promise.resolve(content).then((blob) => {
        const land = async () => { clipboard.push(`${type}:${await blob.text()}`); resolve(); };
        if (hold) writes.push({ type, land: () => void land() }); else void land();
      }, reject);
    }),
  } });
});
afterEach(async () => {
  handle.destroy(); await host.dispose(); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.replaceChildren();
});

describe('R02 one submission at a time', () => {
  it('Back, Escape and confirming again do nothing while the first one runs', async () => {
    let done = () => {};
    deliver.mockImplementation(() => new Promise<void>((r) => (done = r)));
    await mount([output('image-edit-prompt')]);
    annotate(); await send();
    button('Back')?.click(); await flush();
    key('Escape'); await flush();
    key('Enter', { metaKey: true }); await flush();
    if (!$('.preview')) await send();
    key('Enter', { metaKey: true }); await flush();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect($('.preview')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    done(); await wait(3000);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
  });
  it('a delivery that hangs can be given up: aborted, not reported as sent, nothing lost', async () => {
    let signal!: AbortSignal; let done = () => {};
    deliver.mockImplementation((_p, o) => ((signal = o.signal), new Promise<void>((r) => (done = r))));
    await mount([output('image-edit-prompt')]);
    annotate(); await send(); await wait(5100);
    button('Stop waiting')!.click(); await flush();
    expect(signal.aborted).toBe(true);
    expect($('.problem')!.textContent).toContain('may still');
    done(); await wait(3000);
    expect(onClose).not.toHaveBeenCalled();
    expect(handle.getSession().items).toHaveLength(1);
    expect($('.preview')).not.toBeNull();
  });
});

describe('R07 history before closing', () => {
  const slow = (ms: number) => vi.fn((_s: unknown, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)));
  }));
  it('Escape in the copy step waits for a slow store', async () => {
    let stored = false;
    const push = slow(4000);
    const store = storage({ pushHistory: (s, sig) => push(s, sig).then(() => void (stored = true)) });
    onClose.mockImplementation(() => void host.dispose());
    await mount([output('image-edit-prompt', copies), store]);
    annotate(); await send(); await wait(500);
    expect($('.handoff')).not.toBeNull();
    button('Copy image')!.click(); await flush();
    key('Escape'); await wait(2000);
    expect(onClose).not.toHaveBeenCalled();
    expect(root.textContent).toContain('Saving to the history');
    await wait(2500);
    expect(stored).toBe(true);
    expect(store.clearDraft).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
  });
  it('a failing store is said, can be tried again, and leaves no old draft', async () => {
    const push = vi.fn().mockRejectedValueOnce(new Error('quota')).mockResolvedValue(undefined);
    const store = storage({ pushHistory: push });
    await mount([output('image-edit-prompt', copies), store]);
    annotate(); await send(); await wait(500);
    // The picture is still on offer, so nothing is recorded as sent yet.
    expect(push).not.toHaveBeenCalled();
    button('Copy image')!.click(); await wait(500);
    expect(onClose).not.toHaveBeenCalled();
    expect(root.textContent).toContain('not saved to the history');
    expect(store.clearDraft).toHaveBeenCalled();
    button('Save again')!.click(); await wait(5000);
    expect(push).toHaveBeenCalledTimes(2);
    expect(root.textContent).not.toContain('not saved to the history');
    button('Done')!.click(); await wait(500);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
  });
  it('Done after the text alone records nothing: the draft stays and the layer says why', async () => {
    const store = storage();
    await mount([output('image-edit-prompt', copies), store]);
    annotate(); await send(); await wait(500);
    button('Done')!.click(); await flush();
    expect($('.preview')).toBeNull();
    expect($('.notice')!.textContent!.replaceAll('\u00a0', ' ')).toBe('Text copied. The image is not copied yet. Press “Copy for AI” again, then copy the image.');
    await wait(5000);
    expect(store.pushHistory).not.toHaveBeenCalled();
    expect(store.clearDraft).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(handle.getSession().items).toHaveLength(1);
    key('Escape'); await flush();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('dismissed');
    expect(store.pushHistory).not.toHaveBeenCalled();
    expect(store.clearDraft).not.toHaveBeenCalled();
  });
  it('the same without a copy step: stays until the user decides', async () => {
    const store = storage({ pushHistory: vi.fn().mockRejectedValue(new Error('quota')) });
    await mount([output('image-edit-prompt'), store]);
    annotate(); await send(); await wait(5000);
    expect(onClose).not.toHaveBeenCalled();
    expect($('.notice')!.textContent).toContain('not saved to the history');
    key('Escape'); await flush();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
  });
  it('closing from outside reports only after the write', async () => {
    const dialog = document.body.appendChild(document.createElement('dialog'));
    const push = slow(3000);
    await mount([output('image-edit-prompt', copies), storage({ pushHistory: push })]);
    handle.destroy();
    handle = mountAnnotator(dialog, { host: 'sdk', pluginHost: host, onClose, frame: { id: 'g', redactionMasks: [], surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600 }, asset: { kind: 'blob', blob: png(), mime: 'image/png', source: 'original-media' } } });
    root = document.querySelector('pinmark-annotator')!.shadowRoot!;
    root.querySelector('.media img')!.dispatchEvent(new Event('load'));
    annotate(); await send(); await wait(500);
    button('Copy image')!.click(); await flush();
    dialog.dispatchEvent(new Event('close')); await wait(1000);
    expect(onClose).not.toHaveBeenCalled();
    await wait(2500);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
  });
});

describe('R08 a plain screenshot', () => {
  it('goes out without any annotation', async () => {
    await mount([screenshot], { outputs: { send: 'screenshot-export' } });
    expect(primary().disabled).toBe(false);
    await send(); await wait(3000);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
  });
  it('keeps the annotations that it does not contain', async () => {
    const store = storage();
    await mount([screenshot, store], { outputs: { send: 'screenshot-export' } });
    annotate();
    primary().click(); await flush();
    expect($('.payload')!.textContent).toContain('annotations are not part');
    (root.querySelector('.preview footer .primary') as HTMLButtonElement).click(); await wait(5000);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(store.clearDraft).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(handle.getSession().items).toHaveLength(1);
    expect(primary().disabled).toBe(false);
  });
});

describe('R09 Copy text', () => {
  const all = [output('image-edit-prompt', copies), output('ai-clipboard-som', copies), screenshot, webhook];
  it.each(all.map(({ id }) => id))('copies words when "%s" is chosen for sending', async (send) => {
    await mount(all, { outputs: { send } });
    annotate();
    button('Export')!.click(); button('Copy text')!.click(); await flush();
    expect(clipboard).toHaveLength(1);
    expect(clipboard[0]).toMatch(/^text\/plain:[\s\S]*one/);
    expect(deliver).not.toHaveBeenCalled();
  });
  it('stops at a failure and does not try the next output', async () => {
    const broken = output('ai-clipboard-som', { format: async () => { throw new Error('broken rule'); } });
    await mount([output('image-edit-prompt', copies), broken], { outputs: { text: 'ai-clipboard-som' } });
    annotate();
    button('Export')!.click(); button('Copy text')!.click(); await flush();
    expect(clipboard).toEqual([]);
    expect($('.notice')!.dataset.tone).toBe('error');
  });
  it('is off when nothing can give text', async () => {
    await mount([screenshot, webhook], { outputs: { send: 'webhook-multipart' } });
    annotate();
    button('Export')!.click();
    expect((button('Copy text') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('R14 the notice and the clipboard agree', () => {
  const open = async () => {
    await mount([output('image-edit-prompt', copies)]);
    annotate(); await send(); await wait(500); hold = true;
  };
  it('does not start a second write while one runs', async () => {
    await open();
    button('Copy image')!.click(); button('Copy text again')!.click(); await flush();
    expect(writes.map(({ type }) => type)).toEqual(['image/png']);
    writes[0]!.land(); await flush();
    expect($('#preview-title')!.textContent).toContain('Image copied');
  });
  it('after a stall it can be tried again, and a late write still changes the notice', async () => {
    await open();
    button('Copy image')!.click(); await flush(); await wait(4100);
    expect($('.preview')!.textContent).toContain('not responding');
    button('Copy text again')!.click(); await flush();
    expect(writes).toHaveLength(2);
    writes[1]!.land(); await flush();
    writes[0]!.land(); await flush();
    expect(clipboard.at(-1)).toMatch(/^image/);
    expect($('#preview-title')!.textContent).toContain('Image copied');
  });
});

describe('R11 a drawing that failed is not a refusal', () => {
  const refusal = () => Object.assign(new Error('Cannot read the image pixels (cors)'), { code: 'IMAGE_UNREADABLE', reason: 'cors' });
  it.each([['refusal', refusal(), true], ['encoder', new Error('encode'), false]] as const)('linked image, %s', async (_n, error, blocked) => {
    draw = () => Promise.reject(error);
    await mount([output('image-edit-prompt', copies), screenshot], {}, true);
    button('Export')!.click(); button('Copy screenshot')!.click(); await flush();
    const text = $('.notice')!.textContent!;
    expect(text.includes('does not allow reading its pixels')).toBe(blocked);
    button('Export')!.click();
    expect((button('Copy screenshot') as HTMLButtonElement).disabled).toBe(blocked);
  });
  it.each(['Copy numbered image', 'Download image, copy Markdown'])('%s: says what failed and can be tried again', async (label) => {
    draw = () => Promise.reject(new Error('encode'));
    await mount([createAiClipboardSom()], { outputs: { send: 'ai-clipboard-som' } }, true);
    annotate();
    button('Export')!.click(); button(label)!.click(); await flush();
    expect($('.notice')!.textContent).not.toContain('does not allow reading its pixels');
    expect($('.notice')!.textContent).toContain('try again');
    button('Export')!.click();
    expect((button(label) as HTMLButtonElement).disabled).toBe(false);
  });
  it('a host that cannot draw at all still gets the text, and the preview says that it is text only', async () => {
    await mount([createAiClipboardSom()], { outputs: { send: 'ai-clipboard-som' } }, false, false);
    annotate();
    primary().click(); await flush();
    expect($('.problem')!.hidden).toBe(true);
    expect($('.payload')!.textContent).toContain('Text only');
    expect($('.preview footer .primary')!.textContent).toBe('Copy');
  });
  it('for that host the text is all there is to send, also beside a screenshot output', async () => {
    const store = storage();
    const port = { writeText: async (text: string) => void clipboard.push(`text/plain:${text}`), writePng: async () => undefined };
    await mount([createAiClipboardSom({ clipboard: port }), screenshot, store], { outputs: { send: 'ai-clipboard-som' } }, false, false);
    annotate();
    primary().click(); await flush();
    // Nothing here can draw, so no export is promised.
    expect($('.payload')!.textContent).toContain('there is no image');
    (root.querySelector('.preview footer .primary') as HTMLButtonElement).click(); await wait(5000);
    expect(clipboard).toEqual([expect.stringContaining('one')]);
    expect(store.pushHistory).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
  });
});

describe('routed from lane W1: writes when the layer goes away', () => {
  it('every call of destroy() waits for the draft that is being written', async () => {
    let land = () => {};
    const saveDraft = vi.fn(() => new Promise<void>((r) => { land = r; }));
    await mount([output('image-edit-prompt', copies), storage({ saveDraft })]);
    annotate();
    document.querySelector('pinmark-annotator')!.remove(); await flush();
    expect(saveDraft).toHaveBeenCalledTimes(1);
    const through = vi.fn();
    void Promise.resolve(handle.destroy()).then(through); void Promise.resolve(handle.destroy()).then(through);
    await flush();
    expect(through).not.toHaveBeenCalled();
    land(); await flush();
    expect(through).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('Discard clears the stored draft, after a save that still runs, and only then reports', async () => {
    const log: string[] = []; let land = () => {};
    const saveDraft = vi.fn(async () => { if (saveDraft.mock.calls.length > 1) await new Promise<void>((r) => { land = r; }); log.push('save'); });
    await mount([output('image-edit-prompt', copies), storage({ saveDraft, clearDraft: async () => void log.push('clear') })]);
    annotate(); await wait(3000);
    expect(log).toEqual(['save']);
    $('.surface')!.focus(); key('z', { metaKey: true }); key('z', { ctrlKey: true }); annotate(); await wait(10);
    button('Close annotator')!.click(); await wait(2000);
    button('Discard')!.click(); await flush();
    expect(document.querySelector('pinmark-annotator')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    land(); await flush();
    expect(log).toEqual(['save', 'save', 'clear']);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('dismissed');
  });
  it('Discard clears the stored draft when the latest save failed', async () => {
    const saveDraft = vi.fn(async () => { if (saveDraft.mock.calls.length > 1) throw new Error('quota'); });
    const store = storage({ saveDraft });
    await mount([output('image-edit-prompt', copies), store]);
    annotate(); await wait(3000); annotate(); await wait(3000);
    button('Close annotator')!.click(); await wait(2000);
    button('Discard')!.click(); await flush();
    expect(store.clearDraft).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('dismissed');
  });
});

describe('R04 the preview names the recipient', () => {
  const secret = 'https://hooks.example.com:8443/T0/SECRET?key=SECRET#SECRET';
  it('as scheme and host only, and follows the chosen output', async () => {
    const sends = output('webhook-multipart', { capabilities: ['network'], format: webhook.format, delivery: () => ({ sendsTo: secret }) });
    await mount([sends, output('image-edit-prompt', copies)], { outputs: { send: 'webhook-multipart' } });
    annotate();
    expect(primary().textContent).toBe('Send');
    primary().click(); await flush();
    expect($('.preview header')!.textContent).toContain('It goes to https://hooks.example.com:8443');
    expect(root.innerHTML).not.toContain('SECRET');
    const select = root.querySelector('select')!; select.value = 'image-edit-prompt'; select.dispatchEvent(new Event('change')); await flush();
    expect($('.recipient')!.hidden).toBe(true);
  });
});
