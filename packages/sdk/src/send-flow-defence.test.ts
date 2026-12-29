// Mounts the real annotator with the built-in outputs: a restored draft carries nothing the current
// plugins would not collect, only the focused layer takes shortcuts, and a late save never wins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnnotationSession, AnnotatorPlugin, OutputPayload, OutputPlugin, StoragePlugin } from '@ua/core';
import { createPluginHost } from '@ua/core';
import { addItem, createAttachment, createSession, setEnvironment } from '@ua/core';
import { createAiClipboardSom, createImageEditPrompt, createWebhookMultipart, createPixelResolver, createScreenshotExport, fetchImageWithCors, withLazyPixels } from '@ua/plugins-builtin';
import { createAnnotator as createCustom } from './create-annotator.js';
import { createSendOutput } from './send-output.js';
import { mountAnnotator } from '@ua/ui';

/** Begins like a real one, because downloads that do not are refused. */
const png = (text = 'png') => new Blob([Uint8Array.from(`\x89PNG\r\n\x1a\n${text}`, (c) => c.charCodeAt(0))], { type: 'image/png' });
const flush = async () => { for (let i = 0; i < 80; i += 1) await Promise.resolve(); };
const wait = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await flush(); };

let handle: { destroy(): unknown; getSession(): { items: unknown[] } } | undefined;
let host: ReturnType<typeof createPluginHost> | undefined;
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
function storage(over: Partial<StoragePlugin> = {}) {
  return {
    id: 'store', kind: 'storage', supports: ['sdk'],
    saveDraft: vi.fn(async () => undefined), loadDraft: async () => null,
    clearDraft: vi.fn(async () => undefined), pushHistory: vi.fn(async () => undefined),
    listHistory: async () => [], purgeExpired: async () => 0, ...over,
  } as StoragePlugin;
}

async function resetScenario() {
  if (handle) {
    await handle.destroy();
    handle = undefined;
  }
  if (host) {
    await host.dispose();
    host = undefined;
  }
  onClose.mockReset();
  deliver.mockReset().mockImplementation(async () => undefined);
  clipboard = [];
  writes = [];
  hold = false;
  draw = async () => png('drawn');
  document.body.replaceChildren();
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
/** The notice. A button name in it is held together by spaces that do not break, which read the same. */
const said = () => $('.notice')?.textContent?.replaceAll('\u00a0', ' ') ?? null;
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
  await resetScenario();
  vi.useRealTimers(); vi.unstubAllGlobals(); document.body.replaceChildren();
});

const blobFrame = (id = 'f') => ({
  id, redactionMasks: [], surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600 } as const,
  asset: { kind: 'blob', blob: png(), mime: 'image/png', source: 'original-media' } as const,
});
/** A second layer on the same host. The helpers above then act on it. */
function another(options: Record<string, unknown> = {}, container: HTMLElement = document.body) {
  const next = mountAnnotator(container, { host: 'sdk', pluginHost: host!, onClose, frame: blobFrame('g'), ...options });
  root = [...document.querySelectorAll('pinmark-annotator')].at(-1)!.shadowRoot!;
  root.querySelector('.media img')?.dispatchEvent(new Event('load'));
  return next;
}

describe('R02 closing and sending exclude each other', () => {
  const slowSave = () => {
    let land = () => {};
    const saveDraft = vi.fn(() => new Promise<void>((r) => { land = r; }));
    return { saveDraft, land: () => land() };
  };
  it('a send cannot start while the closing save runs', async () => {
    const slow = slowSave();
    await mount([output('image-edit-prompt'), storage({ saveDraft: slow.saveDraft })]);
    annotate();
    button('Close annotator')!.click(); await flush();
    expect(slow.saveDraft).toHaveBeenCalledTimes(1);
    primary().click(); key('Enter', { metaKey: true }); await flush();
    key('Enter', { metaKey: true }); (root.querySelector('.preview footer .primary') as HTMLButtonElement | null)?.click(); await flush();
    expect(deliver).not.toHaveBeenCalled();
    slow.land(); await flush();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('dismissed');
    expect(deliver).not.toHaveBeenCalled();
  });
  it('sending works again once closing did not go through', async () => {
    await mount([output('image-edit-prompt'), storage({ saveDraft: vi.fn(async () => { throw new Error('quota'); }) })]);
    annotate();
    button('Close annotator')!.click(); await flush();
    key('Enter', { metaKey: true }); await flush();
    expect($('.preview')).toBeNull();
    key('Escape'); await flush();
    await send(); await wait(3000);
    expect(deliver).toHaveBeenCalledTimes(1);
  });
  it('nothing closes under a delivery, however the close was started', async () => {
    let done = () => {};
    deliver.mockImplementation(() => new Promise<void>((r) => (done = r)));
    await mount([output('image-edit-prompt'), storage()]);
    annotate(); primary().click(); await flush();
    button('Close annotator')!.click();
    (root.querySelector('.preview footer .primary') as HTMLButtonElement | null)?.click(); await flush();
    done(); await wait(3000);
    // Either it closed without sending, or it sent; never both.
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose.mock.calls[0]![0]).toBe(deliver.mock.calls.length > 0 ? 'sent' : 'dismissed');
  });
});

describe('R07 one queue for the draft', () => {
  /** Lands each write only when told to, like a slow database without any order of its own. */
  function manualStore() {
    let draft: { masks: number; items: number } | null = null;
    const saves: Array<() => void> = [];
    const plugin = storage({
      saveDraft: vi.fn((s: AnnotationSession) => new Promise<void>((resolve) => {
        const record = { masks: s.frames[0].redactionMasks.length, items: s.items.length };
        saves.push(() => { draft = record; resolve(); });
      })),
      clearDraft: vi.fn(async () => { draft = null; }),
    });
    return { plugin, saves, draft: () => draft };
  }
  it('the save at destroy waits for the autosave, and lands last', async () => {
    const store = manualStore();
    await mount([output('image-edit-prompt'), store.plugin]);
    annotate(); await wait(2000);
    expect(store.saves).toHaveLength(1);
    annotate();
    const through = vi.fn(); void Promise.resolve(handle!.destroy()).then(through); await flush();
    expect(store.saves).toHaveLength(1);
    expect(through).not.toHaveBeenCalled();
    store.saves[0]!(); await flush();
    expect(store.saves).toHaveLength(2);
    store.saves[1]!(); await flush();
    expect(store.draft()).toMatchObject({ items: handle!.getSession().items.length });
    expect(through).toHaveBeenCalledTimes(1);
  });
  it('a late save of a closed layer cannot bring back a draft that the next layer cleared', async () => {
    const store = manualStore();
    await mount([output('image-edit-prompt'), store.plugin], { scopeKey: 'same' });
    annotate(); await wait(2000);
    void handle!.destroy(); await flush();
    handle = another({ scopeKey: 'same' });
    annotate(); await send(); await flush();
    for (let i = 0; i < 6; i += 1) { store.saves.splice(0).forEach((land) => land()); await wait(700); }
    await wait(3000);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(store.plugin.clearDraft).toHaveBeenCalled();
    expect(store.draft()).toBeNull();
  });
  it('a change that arrives after sending does not write the draft again', async () => {
    const store = manualStore();
    let enrich = (_: unknown) => {};
    const slow = { id: 'slow', kind: 'enricher', supports: ['sdk'], enrichItem: () => new Promise((r) => { enrich = r; }) } as unknown as AnnotatorPlugin;
    await mount([output('image-edit-prompt', copies), store.plugin, slow]);
    annotate(); await wait(20); enrich({}); await wait(2000);
    store.saves.splice(0).forEach((land) => land()); await flush();
    await send(); await wait(500);
    expect(store.draft()).toMatchObject({ items: 1 });
    button('Copy image')!.click(); await flush();
    button('Done')!.click(); await wait(3000);
    expect(store.saves).toHaveLength(0);
    expect(store.draft()).toBeNull();
  });
});

describe('R08 what did not leave stays', () => {
  const pngOnly = () => createAiClipboardSom({ config: { action: 'copy-png' } });
  const open = async (over: Partial<StoragePlugin> = {}, options = {}) => {
    const store = storage(over);
    await mount([pngOnly(), store], { outputs: { send: 'ai-clipboard-som' }, ...options });
    return store;
  };
  it('copy-png: shows the text first, then offers it, and is sent only once the text is copied too', async () => {
    const store = await open();
    annotate(); primary().click(); await flush();
    expect($('.payload')!.textContent).toContain('one');
    (root.querySelector('.preview footer .primary') as HTMLButtonElement).click(); await wait(500);
    expect(clipboard).toHaveLength(1); expect(clipboard[0]).toMatch(/^image/);
    expect(store.clearDraft).not.toHaveBeenCalled();
    expect(store.pushHistory).not.toHaveBeenCalled();
    button('Copy text')!.click(); await flush();
    expect(clipboard[1]).toMatch(/^text\/plain:[\s\S]*one/);
    expect(store.pushHistory).toHaveBeenCalledTimes(1);
    button('Done')!.click(); await flush();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
  });
  it('copy-png: leaving with Done or Escape before the text keeps the annotations', async () => {
    for (const way of ['Done', 'Escape'] as const) {
      const store = await open();
      annotate(); await send(); await wait(500);
      if (way === 'Escape') key('Escape'); else button('Done')!.click();
      await flush();
      expect(root.textContent, way).toContain('still here');
      await wait(5000);
      expect(onClose, way).not.toHaveBeenCalled();
      expect(store.clearDraft, way).not.toHaveBeenCalled();
      expect(handle!.getSession().items, way).toHaveLength(1);
      expect(primary().disabled, way).toBe(false);
      await resetScenario();
    }
  });
  const textFirst = async (over: Partial<StoragePlugin> = {}, options = {}) => {
    const store = storage(over);
    const port = { writeText: async (text: string) => void clipboard.push(`text/plain:${text}`), writePng: async () => undefined };
    await mount([createAiClipboardSom({ clipboard: port }), store], { outputs: { send: 'ai-clipboard-som' }, ...options });
    annotate(); await wait(500); await send(); await wait(500);
    expect(clipboard).toHaveLength(1); expect(clipboard[0]).toMatch(/^text\/plain/);
    expect($('.handoff')).not.toBeNull();
    return store;
  };
  it('copy-text: leaving with Done or Escape before the picture is not sent and keeps the annotations', async () => {
    for (const way of ['Done', 'Escape'] as const) {
      const store = await textFirst();
      if (way === 'Escape') key('Escape'); else button('Done')!.click();
      await flush();
      expect($('.preview'), way).toBeNull();
      expect(said(), way).toBe('Text copied. The image is not copied yet. Press “Copy for AI” again, then copy the image.');
      // Not the tick of something that is done, and it does not go away by itself.
      expect($('.notice')!.dataset.tone, way).toBe('info');
      expect($('.notice svg'), way).toBeNull();
      await wait(60_000);
      expect(said(), way).toBe('Text copied. The image is not copied yet. Press “Copy for AI” again, then copy the image.');
      expect(store.pushHistory, way).not.toHaveBeenCalled();
      expect(store.clearDraft, way).not.toHaveBeenCalled();
      expect(onClose, way).not.toHaveBeenCalled();
      expect(handle!.getSession().items, way).toHaveLength(1);
      expect(primary().disabled, way).toBe(false);
      button('Close annotator')!.click(); await flush();
      expect(onClose, way).toHaveBeenCalledExactlyOnceWith('dismissed');
      expect(store.pushHistory, way).not.toHaveBeenCalled();
      expect(store.clearDraft, way).not.toHaveBeenCalled();
      await resetScenario();
    }
  });
  it('copy-text: is sent once the picture leaves via Copy image or Download image, then Done/Escape closes', async () => {
    const cases: Array<[string, 'Done' | 'Escape']> = [
      ['Copy image', 'Done'],
      ['Copy image', 'Escape'],
      ['Download image', 'Done'],
    ];
    for (const [take, way] of cases) {
      const store = await textFirst();
      expect(store.pushHistory, `${take}/${way}`).not.toHaveBeenCalled();
      expect(store.clearDraft, `${take}/${way}`).not.toHaveBeenCalled();
      button(take)!.click(); await flush();
      expect(store.pushHistory, `${take}/${way}`).toHaveBeenCalledTimes(1);
      expect(store.clearDraft, `${take}/${way}`).toHaveBeenCalledTimes(1);
      expect(onClose, `${take}/${way}`).not.toHaveBeenCalled();
      if (way === 'Escape') key('Escape'); else button('Done')!.click();
      await flush();
      expect(onClose, `${take}/${way}`).toHaveBeenCalledExactlyOnceWith('sent');
      await resetScenario();
    }
  });
  it('copy-text: taking the picture again, either way, records nothing twice', async () => {
    const store = await textFirst();
    button('Copy image')!.click(); await flush();
    expect(clipboard[1]).toMatch(/^image/);
    button('Copy image')!.click(); await flush();
    button('Download image')!.click(); await flush();
    button('Copy text again')!.click(); await flush();
    button('Done')!.click(); await flush();
    expect(store.pushHistory).toHaveBeenCalledTimes(1);
    expect(store.clearDraft).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
  });
  it('copy-text: Chinese handoff wording names the primary button as shown', async () => {
    await textFirst({}, { language: 'zh' });
    button('完成')!.click(); await flush();
    expect(said()).toBe('文字已复制，图片还没复制。再点「复制给 AI」，接着复制图片。');
    expect(said()).toContain(`「${primary().textContent}」`);
  });
  it('copy-text: named button leads back to the picture and a new edit clears the notice', async () => {
    const store = await textFirst();
    button('Done')!.click(); await flush();
    expect(said()).toContain(`Press “${primary().textContent}” again`);
    // On one line, also where the notice wraps.
    expect($('.notice')!.textContent).toContain('“Copy\u00a0for\u00a0AI”');
    primary().click(); await flush();
    expect($('.notice')).toBeNull();
    expect($('.handoff')).toBeNull();
    (root.querySelector('.preview footer .primary') as HTMLButtonElement).click(); await wait(500);
    expect(clipboard).toHaveLength(2); expect(clipboard[1]).toMatch(/^text\/plain/);
    expect($('.handoff')).not.toBeNull();
    button('Copy image')!.click(); await flush();
    expect(store.pushHistory).toHaveBeenCalledTimes(1);
    button('Done')!.click(); await flush();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
    await resetScenario();

    await textFirst();
    key('Escape'); await flush();
    expect($('.notice')).not.toBeNull();
    annotate(); await flush();
    expect($('.notice')).toBeNull();
    expect(handle!.getSession().items).toHaveLength(2);
  });
  it('copy-text: teardown before the picture preserves draft and dialog close after picture marks sent', async () => {
    const store1 = await textFirst();
    await handle!.destroy();
    handle = undefined;
    expect(store1.saveDraft).toHaveBeenCalledTimes(1);
    expect(store1.clearDraft).not.toHaveBeenCalled();
    expect(store1.pushHistory).not.toHaveBeenCalled();
    await resetScenario();

    const store2 = await textFirst();
    document.querySelector('pinmark-annotator')!.remove(); await flush();
    expect(store2.pushHistory).not.toHaveBeenCalled();
    expect(store2.clearDraft).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('dismissed');
    await resetScenario();

    const store3 = await textFirst();
    button('Copy image')!.click(); await flush();
    document.querySelector('pinmark-annotator')!.remove(); await flush();
    expect(store3.pushHistory).toHaveBeenCalledTimes(1);
    expect(store3.clearDraft).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
  });
  it('copy-text: a history that fails is said in the step, which still closes', async () => {
    const store = await textFirst({ pushHistory: vi.fn(async () => { throw new Error('quota'); }) });
    button('Copy image')!.click(); await flush();
    expect($('.preview')!.textContent).toContain('not saved to the history');
    expect(onClose).not.toHaveBeenCalled();
    button('Done')!.click(); await flush();
    expect(store.pushHistory).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
  });
  /** Words only, although the picture can be read. */
  const textOnly = () => output('text-only', { format: async (s, _o, { text }) => ({ kind: 'text', text: text.formatAnnotatedMarkdown(s) }) });
  /** Makes the picture and sends the words alone. */
  const wordsOnly = () => output('words-only', { outgoing: (p) => (p.kind === 'bundle' ? { kind: 'text', text: p.text } : p) });
  it('text-only and words-only beside a screenshot export keep the draft until exported; export alone leaves open', async () => {
    const store1 = storage();
    await mount([textOnly(), createScreenshotExport(), store1], { outputs: { send: 'text-only' } });
    annotate(); primary().click(); await flush();
    expect($('.payload')!.textContent).toContain('the image is not sent');
    expect($('.payload')!.textContent).not.toContain('there is no image');
    (root.querySelector('.preview footer .primary') as HTMLButtonElement).click(); await flush();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(said()).toBe('Text sent. The image is not sent. Use “Export” to copy or download it.');
    expect(said()).toContain(`Use “${button('Export')!.getAttribute('aria-label')}” to`);
    expect($('.notice')!.dataset.tone).toBe('info');
    await wait(5000);
    expect($('.notice')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(store1.clearDraft).not.toHaveBeenCalled(); expect(store1.pushHistory).not.toHaveBeenCalled();
    expect(handle!.getSession().items).toHaveLength(1);
    // The menu that the notice names has the picture, and with it everything has left.
    button('Export')!.click(); await flush();
    expect($('.notice')).toBeNull();
    button('Copy screenshot')!.click(); await flush();
    expect(clipboard).toEqual([expect.stringMatching(/^image\/png/)]);
    expect(store1.pushHistory).toHaveBeenCalledTimes(1);
    expect(store1.clearDraft).toHaveBeenCalledTimes(1);
    button('Close annotator')?.click(); await wait(3000);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
    expect(store1.pushHistory).toHaveBeenCalledTimes(1);
    await resetScenario();

    const store2 = storage();
    await mount([textOnly(), createScreenshotExport(), store2], { outputs: { send: 'text-only' } });
    annotate();
    button('Export')!.click(); button('Copy screenshot')!.click(); await flush();
    expect(clipboard).toEqual([expect.stringMatching(/^image\/png/)]);
    await wait(5000);
    expect(onClose).not.toHaveBeenCalled();
    expect(store2.pushHistory).not.toHaveBeenCalled(); expect(store2.clearDraft).not.toHaveBeenCalled();
    await resetScenario();

    const store3 = storage();
    await mount([wordsOnly(), createScreenshotExport(), store3], { outputs: { send: 'words-only' } });
    annotate(); await send(); await flush();
    expect(said()).toBe('Text sent. The image is not sent. Use “Export” to copy or download it.');
    await wait(5000);
    expect(onClose).not.toHaveBeenCalled();
    expect(store3.clearDraft).not.toHaveBeenCalled(); expect(store3.pushHistory).not.toHaveBeenCalled();
  });
  it('text-only and words-only without a screenshot export complete as sent', async () => {
    const store1 = storage();
    await mount([textOnly(), store1], { outputs: { send: 'text-only' } });
    annotate(); primary().click(); await flush();
    expect($('.payload')!.textContent).toContain('there is no image');
    (root.querySelector('.preview footer .primary') as HTMLButtonElement).click(); await wait(5000);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
    expect(store1.clearDraft).toHaveBeenCalledTimes(1);
    await resetScenario();

    const store2 = storage();
    await mount([wordsOnly(), store2], { outputs: { send: 'words-only' } });
    annotate();
    button('Export')!.click();
    for (const label of ['Copy numbered image', 'Copy screenshot', 'Download screenshot']) expect((button(label) as HTMLButtonElement).disabled).toBe(true);
    button('Export')!.click();
    await send(); await flush();
    expect(said()).toBe('Sent without the image.');
    expect($('.notice')!.dataset.tone).toBe('success');
    await wait(5000);
    expect(store2.pushHistory).toHaveBeenCalledTimes(1); expect(store2.clearDraft).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
  });
  it('any output that delivers a picture alone keeps the annotations', async () => {
    const store = storage();
    const custom = output('custom', { format: async (_s, _o, { images }) => ({ kind: 'bundle', text: '', annotatedPng: await images.annotated() }) });
    await mount([custom, store], { outputs: { send: 'custom' } });
    annotate(); primary().click(); await flush();
    expect($('.payload')!.textContent).toContain('They stay here');
    (root.querySelector('.preview footer .primary') as HTMLButtonElement).click(); await wait(5000);
    expect(onClose).not.toHaveBeenCalled(); expect(store.clearDraft).not.toHaveBeenCalled();
  });
  it('an output that leaves reference images out keeps them, and exporting the picture does not make up for them', async () => {
    const bytes = new Uint8Array(24); bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const image = await createAttachment({ blob: new Blob([bytes], { type: 'image/png' }) });
    const session = addItem(createSession({ scopeKey: 'k', frame: blobFrame() }), { shape: { kind: 'pin', pointPct: { x: 5, y: 5 } }, comment: 'one', attachments: [image] });

    const store1 = storage();
    await mount([textOnly(), store1], { outputs: { send: 'text-only' }, initialSession: session });
    primary().click(); await flush();
    expect($('.left-out')!.textContent).toContain('reference images');
    (root.querySelector('.preview footer .primary') as HTMLButtonElement).click(); await wait(5000);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled(); expect(store1.clearDraft).not.toHaveBeenCalled();
    await resetScenario();

    const store2 = storage();
    await mount([textOnly(), createScreenshotExport(), store2], { outputs: { send: 'text-only' }, initialSession: session });
    await send(); await flush();
    expect(said()).toBe('Sent without your reference images. Everything is still here.');
    button('Export')!.click(); button('Copy screenshot')!.click(); await wait(5000);
    expect(clipboard).toEqual([expect.stringMatching(/^image\/png/)]);
    expect(onClose).not.toHaveBeenCalled();
    expect(store2.clearDraft).not.toHaveBeenCalled(); expect(store2.pushHistory).not.toHaveBeenCalled();
  });
  /** Two annotations, the second one with two reference images. */
  const withThree = async () => {
    const image = async (n: number) => {
      const bytes = new Uint8Array(24); bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n]);
      return createAttachment({ blob: new Blob([bytes], { type: 'image/png' }) });
    };
    const shape = { kind: 'pin', pointPct: { x: 5, y: 5 } } as const;
    let session = createSession({ scopeKey: 'k', frame: blobFrame() });
    session = addItem(session, { shape, comment: 'one', attachments: [await image(1)] });
    return addItem(session, { shape, comment: 'two', attachments: [await image(2), await image(3)] });
  };
  const REF_SUBSETS = [[], [0], [1], [0, 1], [0, 1, 2]] as const;
  async function verifyRefSubsets(kind: 'bundle' | 'multipart') {
    for (const taken of REF_SUBSETS) {
      const label = `${kind}:${JSON.stringify(taken)}`;
      const store = storage();
      // Names every file in its text, which must not count.
      const some = output('some', { format: async (s, _o, { text, attachments }) => {
        const files = attachments.filter((_a, i) => (taken as readonly number[]).includes(i));
        const words = text.formatAnnotatedMarkdown(s);
        if (kind === 'bundle') return { kind, text: words, attachments: files };
        return { kind, metadata: { words }, files: files.map(({ assetId, filename, blob }) => ({ field: filename, filename, blob, assetId })) };
      } });
      await mount([some, store], { outputs: { send: 'some' }, initialSession: await withThree() });
      primary().click(); await flush();
      const shown = $('.payload')!.textContent!;
      (root.querySelector('.preview footer .primary') as HTMLButtonElement).click(); await wait(5000);
      expect(deliver, label).toHaveBeenCalledTimes(1);
      if (taken.length === 3) {
        expect(onClose, label).toHaveBeenCalledExactlyOnceWith('sent');
        expect(store.clearDraft, label).toHaveBeenCalledTimes(1);
      } else {
        expect(onClose, label).not.toHaveBeenCalled();
        expect(store.clearDraft, label).not.toHaveBeenCalled(); expect(store.pushHistory, label).not.toHaveBeenCalled();
        if (taken.length === 0) {
          expect(shown, label).toContain('Your reference images are not sent');
        } else {
          const left = [0, 1, 2].filter((i) => !(taken as readonly number[]).includes(i));
          const owners = [...new Set(left.map((i) => (i === 0 ? 1 : 2)))];
          expect(shown, label).toContain(`${left.length} of your 3 reference images (annotation${owners.length > 1 ? 's' : ''} ${owners.join(', ')})`);
        }
      }
      await resetScenario();
    }
  }
  it('bundle carrying partial or full subsets of three reference images', async () => {
    await verifyRefSubsets('bundle');
  });
  it('multipart carrying partial or full subsets of three reference images', async () => {
    await verifyRefSubsets('multipart');
  });
  it('says on the canvas what stayed and asks before closing after a picture-only export', async () => {
    const store = storage();
    const some = output('some', { format: async (s, _o, { text, attachments }) => ({ kind: 'bundle', text: text.formatAnnotatedMarkdown(s), attachments: attachments.slice(0, 2) }) });
    await mount([some, store], { outputs: { send: 'some' }, initialSession: await withThree() });
    await send(); await flush();
    expect($('.notice')!.textContent).toBe('Sent without 1 of your 3 reference images (annotation 2). Everything is still here.');
    await resetScenario();

    await mount([createAiClipboardSom(), storage()], { confirmClose: true });
    annotate();
    button('Export')!.click(); button('Copy numbered image')!.click(); await flush();
    expect(clipboard).toHaveLength(1);
    button('Close annotator')!.click(); await flush();
    expect(onClose).not.toHaveBeenCalled();
    key('Escape'); button('Export')!.click(); button('Copy text')!.click(); await flush();
    button('Close annotator')!.click(); await flush();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('dismissed');
  });
});

describe('R11 a request that failed for now is not a refusal', () => {
  const URL_A = 'https://cdn.example/a.png';
  const OUTPUTS = ['image-edit-prompt', 'ai-clipboard-som', 'webhook-multipart', 'host-callback'] as const;
  const sentToHost = vi.fn();
  const respond = (status: number) => vi.stubGlobal('fetch', vi.fn(async () => new Response(status === 200 ? png('real') : 'x', { status, headers: { 'content-type': 'image/png' } })));
  const linkedHost = async (sendId: string) => {
    const pixels = createPixelResolver(fetchImageWithCors);
    const real = { redact: async () => png('d'), annotate: async () => png('d'), crop: async () => png('d') };
    host = createPluginHost({ host: 'sdk', plugins: [createImageEditPrompt({ pixels }), createAiClipboardSom(), createWebhookMultipart({ config: { url: 'https://hooks.example.com/x' }, pixels }), createSendOutput(sentToHost), createScreenshotExport()], compositor: withLazyPixels(real, pixels) });
    await host.setup();
    handle = mountAnnotator(document.body, { host: 'sdk', pluginHost: host, onClose, outputs: { send: sendId }, frame: { ...blobFrame(), asset: { kind: 'url', url: URL_A, reason: 'cors' } } });
    root = document.querySelector('pinmark-annotator')!.shadowRoot!;
    root.querySelector('.media img')!.dispatchEvent(new Event('load'));
  };
  it('503 says so and a retry gets the picture across all outputs', async () => {
    for (const sendId of OUTPUTS) {
      respond(503);
      await linkedHost(sendId);
      annotate(); primary().click(); await flush();
      expect($('.problem')!.hidden, sendId).toBe(false);
      expect($('.problem')!.textContent, sendId).toContain('503');
      expect(root.textContent, sendId).not.toContain('does not allow reading its pixels');
      respond(200);
      button('Try again')!.click(); await flush();
      expect($('.problem')!.hidden, sendId).toBe(true);
      expect(root.querySelector('.payload img'), sendId).not.toBeNull();
      await resetScenario();
    }
  });
  it('damaged data says so and a retry gets the picture across all outputs', async () => {
    for (const sendId of OUTPUTS) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { headers: { 'content-type': 'image/png' } })));
      await linkedHost(sendId);
      annotate(); primary().click(); await flush();
      expect($('.problem')!.textContent, sendId).toContain('damaged image data');
      respond(200);
      button('Try again')!.click(); await flush();
      expect($('.problem')!.hidden, sendId).toBe(true);
      expect(root.querySelector('.payload img'), sendId).not.toBeNull();
      await resetScenario();
    }
  });
  it('404 and 410 are named, offer no retry, disable image exports, and let text go alone across all outputs', async () => {
    for (const sendId of OUTPUTS) {
      for (const status of [404, 410] as const) {
        const label = `${sendId}:${status}`;
        respond(status);
        await linkedHost(sendId);
        annotate(); primary().click(); await flush();
        expect($('.problem')!.hidden, label).toBe(true);
        expect($('.payload')!.textContent, label).toContain(`no longer on its server (HTTP ${status})`);
        expect(root.textContent, label).not.toContain('does not allow reading its pixels');
        expect(button('Try again'), label).toBeUndefined();
        expect((root.querySelector('.preview footer .primary') as HTMLButtonElement).disabled, label).toBe(false);
        // The menu has learned it as well, without a failure of its own.
        button('Back')!.click(); button('Export')!.click();
        expect((button('Copy numbered image') as HTMLButtonElement).disabled, label).toBe(true);
        expect((button('Copy screenshot') as HTMLButtonElement).disabled, label).toBe(true);
        expect((button('Copy text') as HTMLButtonElement).disabled, label).toBe(false);
        expect($('.menu-note')!.textContent, label).toContain(`HTTP ${status}`);
        await resetScenario();
      }
    }
  });
  it('HTTP 403, 401, and 451 count as a refusal for the host', async () => {
    for (const status of [403, 401, 451] as const) {
      sentToHost.mockReset();
      respond(status);
      await linkedHost('host-callback');
      annotate(); await send(); await flush();
      expect(sentToHost.mock.lastCall![0], String(status)).toMatchObject({ image: null, text: expect.stringContaining('one') });
      await resetScenario();
    }
  });
  it('copy-png and download need the picture: 404 is said before confirming, which stays off', async () => {
    for (const action of ['copy-png', 'download'] as const) {
      respond(404);
      const pixels = createPixelResolver(fetchImageWithCors);
      const real = { redact: async () => png('d'), annotate: async () => png('d'), crop: async () => png('d') };
      host = createPluginHost({ host: 'sdk', plugins: [createAiClipboardSom({ config: { action } })], compositor: withLazyPixels(real, pixels) });
      await host.setup();
      handle = mountAnnotator(document.body, { host: 'sdk', pluginHost: host, onClose, outputs: { send: 'ai-clipboard-som' }, frame: { ...blobFrame(), asset: { kind: 'url', url: URL_A, reason: 'cors' } } });
      root = document.querySelector('pinmark-annotator')!.shadowRoot!;
      root.querySelector('.media img')!.dispatchEvent(new Event('load'));
      annotate(); primary().click(); await flush();
      expect($('.problem')!.textContent, action).toBe('The image is no longer on its server (HTTP 404). Copy text still works.');
      expect((root.querySelector('.preview footer .primary') as HTMLButtonElement).disabled, action).toBe(true);
      expect(button('Try again'), action).toBeUndefined();
      key('Escape'); button('Export')!.click(); button('Copy text')!.click(); await flush();
      expect(clipboard, action).toEqual([expect.stringContaining('one')]);
      await resetScenario();
    }
  });
  it('the export menu stays retryable after 503 and disables image export after 404', async () => {
    for (const [status, off] of [[503, false], [404, true]] as const) {
      respond(status);
      await linkedHost('image-edit-prompt');
      annotate();
      button('Export')!.click(); button('Copy screenshot')!.click(); await flush();
      expect($('.notice')!.textContent, String(status)).toContain(`HTTP ${status}`);
      expect($('.notice')!.textContent!.includes('try again'), String(status)).toBe(!off);
      button('Export')!.click();
      expect((button('Copy screenshot') as HTMLButtonElement).disabled, String(status)).toBe(off);
      if (!off) {
        respond(200);
        button('Copy screenshot')!.click(); await flush();
        expect(clipboard, String(status)).toEqual([expect.stringMatching(/^image\/png/)]);
      }
      await resetScenario();
    }
  });
  it('403 stays a refusal: the text goes alone', async () => {
    respond(403);
    await linkedHost('ai-clipboard-som');
    annotate(); primary().click(); await flush();
    expect($('.problem')!.hidden).toBe(true);
    expect($('.payload')!.textContent).toContain('does not allow reading its pixels');
  });
});

describe('R17 a stored session under other settings', () => {
  const ENV = { browser: { name: 'Chrome', version: '1' }, os: { name: 'macOS', platform: 'mac' }, language: 'en', timeZone: 'UTC', viewport: { w: 1, h: 1 }, screen: { w: 1, h: 1 }, dpr: 1, url: 'https://example.com/', title: 'OLD-TITLE' };
  const old = () => {
    let session = createSession({ scopeKey: 'k', frame: blobFrame() });
    session = addItem(session, { shape: { kind: 'pin', pointPct: { x: 5, y: 5 } }, comment: 'one' });
    session = setEnvironment(session, ENV);
    const dom = { selector: '#old-selector' };
    return { ...session, items: session.items.map((i) => ({ ...i, enrichment: { dom, extras: { 'env-context': { title: 'OLD-TITLE' }, kept: { a: 1 } } } })) } as unknown as typeof session;
  };
  const enricher = (id: string, rest = {}) => ({ id, kind: 'enricher', supports: ['sdk'], enrichItem: async () => ({}), ...rest }) as unknown as AnnotatorPlugin;
  it('drops what no plugin of this host would collect, also from the store', async () => {
    const store = storage();
    await mount([output('image-edit-prompt'), store, enricher('kept')], { initialSession: old() });
    const now = JSON.stringify(handle!.getSession());
    expect(now).not.toContain('OLD-TITLE'); expect(now).not.toContain('old-selector'); expect(now).toContain('"kept"');
    primary().click(); await flush();
    expect(root.textContent).not.toContain('OLD-TITLE');
    key('Escape'); await flush(); key('Escape'); await flush();
    expect(JSON.stringify(vi.mocked(store.saveDraft).mock.calls.at(-1)?.[0] ?? 'OLD-TITLE')).not.toContain('OLD-TITLE');
  });
  it('keeps what is still switched on', async () => {
    await mount([output('image-edit-prompt'), enricher('env-context'), enricher('dom', { capabilities: ['read:dom'] })], { initialSession: old(), environment: { ...ENV, title: 'NEW' } });
    const now = JSON.stringify(handle!.getSession());
    expect(now).toContain('old-selector'); expect(now).toContain('NEW'); expect(now).toContain('env-context');
    expect(now).not.toContain('"kept"');
  });
});

describe('R18 keys reach one layer only', () => {
  const sendTo = vi.fn();
  const two = async (options = {}) => {
    sendTo.mockReset();
    const to = (id: string) => output(id, { deliver: async (p) => void sendTo(id, (p as { text?: string }).text) });
    await mount([to('to-a'), to('to-b'), storage()], { outputs: { send: 'to-a' }, scopeKey: 'a', onClose: () => onClose('a') });
    annotate(); const a = root;
    const b = another({ outputs: { send: 'to-b' }, scopeKey: 'b', onClose: () => onClose('b'), ...options });
    if (!('layout' in options)) annotate();
    return { a, b, rootB: root };
  };
  const fire = (target: EventTarget, k: string, init: KeyboardEventInit = {}) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true, ...init }));
  const previewOf = (r: ShadowRoot) => r.querySelector<HTMLElement>('.preview');
  it('ctrlKey and metaKey + Enter confirm the upper layer only from focus or window', async () => {
    for (const mod of ['ctrlKey', 'metaKey'] as const) {
      for (const at of ['focus', 'window'] as const) {
        const label = `${mod}/${at}`;
        const { a, b, rootB } = await two();
        const target = () => (at === 'focus' ? previewOf(rootB) ?? rootB.querySelector('.surface')! : window);
        // The lower one has a preview open too: the worst case.
        (a.querySelector('.capsule .btn.primary') as HTMLButtonElement).click(); await flush();
        (rootB.querySelector('.capsule .btn.primary') as HTMLButtonElement).click(); await flush();
        fire(target(), 'Enter', { [mod]: true }); await flush();
        expect(sendTo.mock.calls.map(([id]) => id), label).toEqual(['to-b']);
        await b.destroy();
        await resetScenario();
      }
    }
  });
  it('Escape closes the upper one, and then the lower one can be used again', async () => {
    const { a, rootB } = await two();
    (rootB.querySelector('.capsule .btn.primary') as HTMLButtonElement).click(); await flush();
    fire(previewOf(rootB)!, 'Escape'); await flush();
    expect(previewOf(rootB)).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fire(rootB.querySelector('.surface')!, 'Escape'); await flush();
    expect(onClose.mock.calls).toEqual([['b']]);
    root = a;
    key('Enter', { metaKey: true }); await flush(); key('Enter', { metaKey: true }); await flush();
    expect(sendTo.mock.calls.map(([id]) => id)).toEqual(['to-a']);
  });
  it('the layer with the focus wins over a newer one', async () => {
    const { a } = await two({ layout: 'inline', target: document.body.appendChild(document.createElement('img')) });
    fire(a.querySelector('.surface')!, 'Enter', { ctrlKey: true }); await flush();
    expect(previewOf(a)).not.toBeNull();
  });
  it('a lower layer does not take the focus when its delivery fails late', async () => {
    let fail = (_: Error) => {};
    deliver.mockImplementation(() => new Promise((_r, reject) => { fail = reject; }));
    await mount([output('image-edit-prompt')], { scopeKey: 'a' });
    annotate(); await send(); await flush();
    const b = another({ scopeKey: 'b' });
    const hostB = document.activeElement;
    expect((hostB as HTMLElement).shadowRoot).toBe(root);
    fail(new Error('no')); await flush();
    expect(document.activeElement).toBe(hostB);
    void b.destroy();
  });
  it('a pasted picture goes to the layer that is in use', async () => {
    const { a, rootB } = await two();
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'x.png', { type: 'image/png' });
    const event = Object.assign(new Event('paste', { bubbles: true, composed: true, cancelable: true }), { clipboardData: { files: [file], items: [], types: ['Files'] } });
    rootB.querySelector('.surface')!.dispatchEvent(event); await flush();
    expect(a.textContent).not.toMatch(/image/i.test(rootB.textContent!) ? /Click where|click where/ : /$^/);
    expect(event.defaultPrevented).toBe(true);
    expect(a.innerHTML.includes('blob:') && a.querySelectorAll('.held, .thumb').length > 0).toBe(false);
  });
});

describe('R07 through the SDK, as the reviewer did it', () => {
  it('close, reopen, hide a second area, send, release the old save', async () => {
    let draft: AnnotationSession | null = null; const history: AnnotationSession[] = []; const held: Array<() => void> = []; let holding = true;
    const store = storage({
      saveDraft: vi.fn(async (s: AnnotationSession) => { if (holding) await new Promise<void>((r) => held.push(r)); draft = s; }),
      loadDraft: async () => draft, clearDraft: vi.fn(async () => { draft = null; }),
      pushHistory: vi.fn(async (s: AnnotationSession) => void history.push(s)),
    });
    const capture = { id: 'cap', kind: 'capture', supports: ['sdk'], canCapture: () => true, capture: async () => ({ frame: { ...blobFrame(crypto.randomUUID()), surface: { ...blobFrame().surface, srcUrl: 'https://a.example/p.png' } } }) } as unknown as AnnotatorPlugin;
    const onSend = vi.fn();
    const annotator = createCustom({ plugins: [capture, store], onSend, scopeKey: 'same', confirmClose: false, compositor: { redact: async () => png(), annotate: async () => png(), crop: async () => png() } });
    const show = () => { root = [...document.querySelectorAll('pinmark-annotator')].at(-1)!.shadowRoot!; root.querySelector('.media img')?.dispatchEvent(new Event('load')); };
    const mask = (x: number) => { button('Black out an area')!.click(); for (const [t, d] of [['pointerdown', 0], ['pointermove', 60], ['pointerup', 60]] as const) $('.surface')!.dispatchEvent(new PointerEvent(t, { clientX: x + d, clientY: 300 + d, button: 0, isPrimary: true, pointerId: 1, bubbles: true, composed: true })); };
    await annotator.open({}); show();
    annotate(); mask(300); await wait(2000);
    expect(held).toHaveLength(1);
    annotator.close();
    const reopened = vi.fn(); void annotator.open({}).then(reopened); await wait(1000);
    const waited = reopened.mock.calls.length === 0;
    if (waited) { holding = false; held.forEach((r) => r()); await wait(300); }
    expect(reopened).toHaveBeenCalled();
    show();
    expect(draft!.frames[0].redactionMasks).toHaveLength(1);
    await wait(50); mask(500); button('Annotate')!.click(); await flush();
    await send(); await wait(3000);
    holding = false; held.forEach((r) => r()); await wait(3000);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(draft).toBeNull();
    expect(history).toHaveLength(1);
    expect(history[0].frames[0].redactionMasks).toHaveLength(2);
    handle = { destroy: () => annotator.destroy(), getSession: () => ({ items: [] }) };
  });
  it('a store that never answers holds reopening up for 30 s at most', async () => {
    const store = storage({ saveDraft: vi.fn(() => new Promise<void>(() => undefined)) });
    const capture = { id: 'cap', kind: 'capture', supports: ['sdk'], canCapture: () => true, capture: async () => ({ frame: blobFrame(crypto.randomUUID()) }) } as unknown as AnnotatorPlugin;
    const annotator = createCustom({ plugins: [capture, store], onSend: vi.fn(), scopeKey: 'same', confirmClose: false });
    await annotator.open({}); root = document.querySelector('pinmark-annotator')!.shadowRoot!; root.querySelector('.media img')!.dispatchEvent(new Event('load'));
    annotate(); await wait(2000); annotator.close();
    const reopened = vi.fn(); void annotator.open({}).then(reopened);
    await wait(29_000); expect(reopened).not.toHaveBeenCalled();
    await wait(1_500); expect(reopened).toHaveBeenCalled();
    handle = { destroy: () => void annotator.destroy(), getSession: () => ({ items: [] }) };
  });
});

describe('R18 a comment may also leave as a `comment` field of an upload', () => {
  const fields = (key: 'comment' | 'note', change = (comment: string) => comment) => output('fields', { format: async (s, _o, { images }) => ({
    kind: 'multipart',
    metadata: { annotations: s.items.map(({ seq, comment }) => ({ seq, [key]: change(comment) })) },
    files: [{ field: 'annotated', filename: 'annotated.png', blob: await images.annotated() }],
  }) });
  const SECRET = 'mail jo@example.com, token=abcdef0123456789abcdef'; // gitleaks:allow (made-up token for the redaction test)
  const open = async (plugin: OutputPlugin) => {
    const store = storage();
    let session = createSession({ scopeKey: 'k', frame: blobFrame() });
    for (const comment of [SECRET, 'two']) session = addItem(session, { shape: { kind: 'pin', pointPct: { x: 5, y: 5 } }, comment });
    await mount([plugin, store], { outputs: { send: 'fields' }, initialSession: session });
    await send(); await wait(5000);
    expect(deliver).toHaveBeenCalledTimes(1);
    return store;
  };
  it('completes when comment field matches verbatim after redaction, and rejects renamed or shortened fields', async () => {
    const okStore = await open(fields('comment'));
    expect(deliver.mock.calls[0]![0]).toMatchObject({ metadata: { annotations: [{ seq: 1, comment: SECRET }, { seq: 2, comment: 'two' }] } });
    expect(okStore.pushHistory).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('sent');
    await resetScenario();

    const incomplete: Array<[string, OutputPlugin]> = [
      ['under another name, where redaction rewrites it', fields('note')],
      ['shortened', fields('comment', (comment) => comment.slice(0, 3))],
    ];
    for (const [name, plugin] of incomplete) {
      const store = await open(plugin);
      expect(onClose, name).not.toHaveBeenCalled();
      expect(store.pushHistory, name).not.toHaveBeenCalled();
      expect(store.clearDraft, name).not.toHaveBeenCalled();
      await resetScenario();
    }
  });
});

describe('R18 every comment has to leave, as its own line', () => {
  const pin = (x: number) => ({ kind: 'pin', pointPct: { x, y: 5 } }) as const;
  const sessionOf = (...comments: string[]) =>
    comments.reduce((s, comment, i) => addItem(s, { shape: pin(5 + i), comment }), createSession({ scopeKey: 'k', frame: blobFrame() }));
  /** Leaves the first annotation out and adds what its comment could be mistaken for. */
  const dropsFirst = (kind: 'bundle' | 'multipart') => output('drops', { format: async (s, _o, { text, images }) => {
    const words = `${text.formatImageEditPrompt(s, { itemIds: s.items.slice(1).map(({ id }) => id) })}\n1. REDACTED image.`;
    const annotatedPng = await images.annotated();
    if (kind === 'bundle') return { kind, text: words, annotatedPng };
    return { kind, metadata: { words }, files: [{ field: 'annotated', filename: 'annotated.png', blob: annotatedPng }] };
  } });
  it('bundle and multipart without a matching comment line keep the draft across deceptive comments', async () => {
    const deceptive = ['1', 'image', 'Image 1:', '.', 'REDACTED', '2. (x: 6%, y: 5%) two'];
    for (const kind of ['bundle', 'multipart'] as const) {
      for (const comment of deceptive) {
        const label = `${kind}:${comment}`;
        const store = storage();
        await mount([dropsFirst(kind), store], { outputs: { send: 'drops' }, initialSession: sessionOf(comment, 'two') });
        primary().click(); await flush();
        expect($('.payload')!.textContent, label).toContain('Not sent: annotation 1. Everything stays here.');
        (root.querySelector('.preview footer .primary') as HTMLButtonElement).click(); await flush();
        expect(deliver, label).toHaveBeenCalledTimes(1);
        expect($('.notice')!.textContent, label).toBe('Sent without annotation 1. Everything is still here.');
        await wait(5000);
        expect(onClose, label).not.toHaveBeenCalled();
        expect(store.clearDraft, label).not.toHaveBeenCalled(); expect(store.pushHistory, label).not.toHaveBeenCalled();
        await resetScenario();
      }
    }
  });
  it('reworded, shortened, indented, or extended lines stay incomplete, with zh wording', async () => {
    const rewords: Array<[string, (line: string) => string]> = [
      ['shortens a comment', (line) => line.replace('a long comment', 'a long…')],
      ['words it its own way', () => 'Note 1: a long comment'],
      ['indents it', (line) => `  ${line}`],
      ['goes on in the same line', (line) => `${line} (and more)`],
    ];
    for (const [name, reword] of rewords) {
      const store = storage();
      const own = output('own', { format: async (s, _o, { text, images }) => ({
        kind: 'bundle', annotatedPng: await images.annotated(),
        text: text.formatAnnotatedMarkdown(s).split('\n').map((line) => (line.startsWith('1. ') ? reword(line) : line)).join('\n'),
      }) });
      await mount([own, store], { outputs: { send: 'own' }, initialSession: sessionOf('a long comment') });
      await send(); await wait(5000);
      expect(deliver, name).toHaveBeenCalledTimes(1);
      expect(onClose, name).not.toHaveBeenCalled();
      expect(store.clearDraft, name).not.toHaveBeenCalled(); expect(store.pushHistory, name).not.toHaveBeenCalled();
      await resetScenario();
    }

    await mount([dropsFirst('bundle'), storage()], { outputs: { send: 'drops' }, initialSession: sessionOf('1', 'two'), language: 'zh' });
    primary().click(); await flush();
    expect($('.payload')!.textContent).toContain('不会发送标注 1。所有内容都还留在这里。');
    (root.querySelector('.preview footer .primary') as HTMLButtonElement).click(); await flush();
    expect($('.notice')!.textContent).toBe('已发送，但不含标注 1。所有内容都还在这里。');
  });

  /** What redaction would rewrite anywhere else, several lines, no words at all, and reference images. */
  const everyKind = async () => {
    const bytes = new Uint8Array(24); bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const image = await createAttachment({ blob: new Blob([bytes], { type: 'image/png' }) });
    let session = sessionOf('mail jo@example.com, token=abcdef0123456789abcdef', 'first line\n\n2. (x: 6%, y: 5%) second line\n  third', ''); // gitleaks:allow (made-up token for the redaction test)
    session = addItem(session, { shape: pin(40), comment: '', attachments: [image] });
    return addItem(session, { shape: { kind: 'box', bboxPct: { x: 10, y: 10, w: 20, h: 20 } }, comment: 'REDACTED' });
  };
  const sentToHost = vi.fn();
  const port = { writeText: async (text: string) => void clipboard.push(`text/plain:${text}`), writePng: async () => void clipboard.push('image/png:') };
  const saveFile = vi.fn();
  const builtins = {
    'image-edit-prompt': () => createImageEditPrompt({ clipboard: port, saveFile }),
    'copy-text': () => createAiClipboardSom({ clipboard: port, saveFile, config: { action: 'copy-text' } }),
    'copy-png': () => createAiClipboardSom({ clipboard: port, saveFile, config: { action: 'copy-png' } }),
    download: () => createAiClipboardSom({ clipboard: port, saveFile, config: { action: 'download' } }),
    webhook: () => createWebhookMultipart({ config: { url: 'https://hooks.example.com/x' }, httpFetch: async () => new Response('ok') }),
    'host-callback': () => createSendOutput(sentToHost),
  };
  /** The button of the step that takes the other half along, where there is such a step. */
  const SECOND = { 'image-edit-prompt': 'Copy image', 'copy-text': 'Copy image', 'copy-png': 'Copy text' } as Record<string, string | undefined>;
  it('all 6 built-in outputs are complete after redaction, whatever the comments say', async () => {
    for (const name of Object.keys(builtins) as Array<keyof typeof builtins>) {
      const store = storage();
      const plugin = builtins[name]();
      await mount([plugin, store], { outputs: { send: plugin.id }, initialSession: await everyKind() });
      primary().click(); await flush();
      expect($('.payload')!.textContent, name).not.toContain('Not ');
      expect($('.payload')!.textContent, name).not.toContain('stay');
      (root.querySelector('.preview footer .primary') as HTMLButtonElement).click(); await wait(500);
      const second = SECOND[name];
      if (second) { button(second)!.click(); await flush(); button('Done')!.click(); }
      await wait(5000);
      expect(store.pushHistory, name).toHaveBeenCalledTimes(1);
      expect(onClose, name).toHaveBeenCalledExactlyOnceWith('sent');
      await resetScenario();
    }
  });
});
