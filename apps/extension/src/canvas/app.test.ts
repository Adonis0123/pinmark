// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { createIndexedDbStore } from '@ua/browser';
import type { AnnotationSession } from '@ua/core';
import { addItem } from '@ua/core';
import { mountAnnotator } from '@ua/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_REPORT, PNG, UNCHECKED } from '../../test/fake-chrome.js';
import type { CanvasRequest } from '../messaging/messages.js';
import type { PixelStore } from '../pixel-store.js';
import type { Settings } from '../settings.js';
import type { MountAnnotator, MountAnnotatorOptions } from '../ports.js';
import type { CanvasDeps } from './app.js';
import { startCanvas } from './app.js';

const ID = '0b8f8a52-6f0e-4d0e-9a43-0f1a2b3c4d5e';
const IMAGE = '1b8f8a52-6f0e-4d0e-9a43-0f1a2b3c4d5e';
const { viewport, ...page } = PAGE_REPORT.metrics;
const CLAIM = {
  ok: true,
  surface: {
    kind: 'viewport',
    ...page,
    geometry: { bitmapW: 2880, bitmapH: 1724, cssRect: { x: 0, y: 0, ...viewport } },
  },
  sensitiveRects: PAGE_REPORT.sensitiveRects,
  environment: PAGE_REPORT.environment,
};
const PIN = { kind: 'pin', pointPct: { x: 50, y: 50 } } as const;

let root: HTMLElement;
const text = () => root.textContent ?? '';

function setup(over: Partial<CanvasDeps> = {}, replies: Record<string, unknown> = {}) {
  const sent: CanvasRequest[] = [];
  const answers: Record<string, unknown> = { 'claim-capture': CLAIM, ...replies };
  const take = vi.fn<PixelStore['take']>(async () => new Blob([PNG], { type: 'image/png' }));
  const mount = vi.fn<MountAnnotator>(() => ({ getSession: vi.fn(), destroy: vi.fn() }));
  const run = () =>
    startCanvas({
      root,
      captureId: ID,
      sendMessage: async (message) => {
        sent.push(message);
        return answers[message.type];
      },
      pixels: { take } as unknown as PixelStore,
      settings: { load: async () => ({ plugins: {} }) },
      mountAnnotator: mount,
      // Most of these tests read Chinese sentences.
      language: 'zh',
      ...over,
    });
  const options = (): MountAnnotatorOptions => mount.mock.calls[0]![1];
  return { run, sent, take, mount, options };
}

beforeEach(() => {
  root = document.createElement('div');
  document.body.replaceChildren(root);
});
afterEach(() => vi.useRealTimers());

describe('startCanvas', () => {
  it('shows progress until the claim is answered', async () => {
    let answer = (_: unknown) => {};
    const reply = new Promise((resolve) => (answer = resolve));
    const { run } = setup({ sendMessage: () => reply });
    const work = run();
    expect(text()).toBe('正在读取截图…');
    answer(undefined);
    await work;
  });

  it('mounts the annotator with the frame, the session and the environment', async () => {
    const { run, options } = setup();
    await run();
    const { frame, initialSession, environment, host, layout, pluginHost } = options();
    expect([host, layout]).toEqual(['extension', 'fullscreen']);
    expect(frame).toMatchObject({
      surface: CLAIM.surface,
      asset: { kind: 'blob', mime: 'image/png', source: 'browser-screenshot' },
      redactionMasks: CLAIM.sensitiveRects,
    });
    expect(initialSession).toMatchObject({
      scopeKey: 'https://shop.example',
      items: [],
      environment: PAGE_REPORT.environment,
    });
    expect(environment).toEqual(PAGE_REPORT.environment);
    expect(pluginHost.list('output').map((p) => p.id)).toEqual([
      'image-edit-prompt',
      'ai-clipboard-som',
      'screenshot-export',
    ]);
    expect(text()).toContain('仅当前屏');
  });

  it.each([
    ['nothing was chosen', { plugins: {} }, 'ai-clipboard-som'],
    ['the user chose one', { plugins: {}, sendTo: 'image-edit-prompt' }, 'image-edit-prompt'],
    ['it would leave the annotations out', { plugins: {}, sendTo: 'screenshot-export' }, 'ai-clipboard-som'],
    ['the chosen one cannot run', { plugins: {}, sendTo: 'webhook-multipart' }, 'ai-clipboard-som'],
  ])('preselects the output when %s', async (_name, stored, send) => {
    const { run, options } = setup({
      settings: { load: async () => stored },
    });
    await run();
    expect(options().outputs?.send).toBe(send);
  });

  describe('what leaves', () => {
    const HOOK = 'https://hooks.example/x';
    const HOOKED = { 'webhook-multipart': { enabled: true, config: { url: HOOK } } };
    const ENVIRONMENT = /Asia\/Shanghai|zh-CN|"browser"/;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

    const picture = async () => new Blob([PNG], { type: 'image/png' });
    const compositor = { redact: picture, annotate: picture, crop: picture };

    /** The real canvas with one annotation. */
    async function annotated(stored: Settings, over: Partial<CanvasDeps> = {}) {
      const written: string[] = [];
      const read = async (items: ClipboardItem[]) => {
        written.push(await (await items[0]!.getType('text/plain')).text());
      };
      vi.stubGlobal('ClipboardItem', class {
        constructor(private readonly data: Record<string, Promise<Blob>>) {}
        getType = (type: string) => this.data[type];
      });
      const writeText = async (text: string) => void written.push(text);
      vi.stubGlobal('navigator', { ...navigator, clipboard: { write: read, writeText } });
      const request = vi.fn<typeof fetch>(async () => new Response('ok'));
      vi.stubGlobal('fetch', request);
      const settings = { load: async () => stored };
      await setup({ mountAnnotator, settings, compositor, language: 'en', ...over }).run();
      const layer = root.querySelector('pinmark-annotator')!.shadowRoot!;
      layer.querySelector('.media img')!.dispatchEvent(new Event('load'));
      for (const type of ['pointerdown', 'pointerup']) {
        layer.querySelector('.surface')!.dispatchEvent(
          new PointerEvent(type, { clientX: 100, clientY: 100, isPrimary: true, pointerId: 1 }),
        );
      }
      const field = layer.querySelector('textarea')!;
      field.value = 'too close';
      field.dispatchEvent(new Event('input'));
      const click = async (label: string) => {
        [...layer.querySelectorAll('button')]
          .find((b) => [b.textContent, b.getAttribute('aria-label')].includes(label))!
          .click();
        await settle();
      };
      await click('Save annotation');
      return { layer, click, written, request };
    }
    afterEach(() => vi.unstubAllGlobals());

    it.each([undefined, 'image-edit-prompt', 'screenshot-export', 'webhook-multipart'])(
      'copies the text itself when the destination is %s',
      async (sendTo) => {
        const { click, written, request } = await annotated({
          plugins: HOOKED,
          ...(sendTo && { sendTo }),
        });
        await click('Export');
        await click('Copy text');
        expect(written).toEqual([expect.stringContaining('too close')]);
        expect(request).not.toHaveBeenCalled();
      },
    );

    it.each([
      [true, 'ai-clipboard-som'],
      [false, 'ai-clipboard-som'],
      [true, 'webhook-multipart'],
      [false, 'webhook-multipart'],
    ])('follows the switch for browser details (%s, %s)', async (enabled, sendTo) => {
      const { layer, click, written, request } = await annotated({
        sendTo,
        plugins: { ...HOOKED, 'env-context': { enabled } },
      });
      const isHook = sendTo === 'webhook-multipart';
      await click(isHook ? 'Send' : 'Copy for AI');
      const preview = layer.querySelector('.payload')!.textContent!;
      await click(isHook ? 'Send now' : 'Copy');
      const body = request.mock.calls[0]?.[1]?.body;
      const sent = isHook
        ? (await Promise.all([...(body as FormData).values()].map((v) => new Response(v).text()))).join()
        : written.join();
      expect(sent).toContain('too close');
      for (const text of [preview, sent]) {
        expect(ENVIRONMENT.test(text)).toBe(enabled);
        expect(text.includes('shop.example')).toBe(enabled);
      }
    });

    it('keeps nothing on the device, also for those who switched the history on while it had a switch', async () => {
      const SCOPE = 'https://shop.example';
      const historyStore = createIndexedDbStore({ dbName: 'canvas-history' });
      const { click, request } = await annotated(
        { sendTo: 'webhook-multipart', plugins: { ...HOOKED, 'indexeddb-history': { enabled: true } } },
        { historyStore },
      );
      // The layer waits before it writes a draft, and a draft is gone once everything is sent.
      await new Promise((resolve) => setTimeout(resolve, 600));
      const draft = await historyStore.loadDraft(SCOPE, new AbortController().signal);
      await click('Send');
      await click('Send now');
      expect(request).toHaveBeenCalledOnce();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect({ draft, history: await historyStore.listHistory(SCOPE) }).toEqual({
        draft: null,
        history: [],
      });
    });
  });

  describe('areas that could not be checked', () => {
    const WARNING = 'Part of this page could not be checked for sensitive fields.';
    const mounted = async (extra: object) => {
      const { run, options } = setup({}, { 'claim-capture': { ...CLAIM, ...extra } });
      await run();
      return options().frame;
    };
    /** Text of the real export menu, which is where the user meets the warning first. */
    const menu = async (extra: object) => {
      const claim = { 'claim-capture': { ...CLAIM, ...extra } };
      await setup({ mountAnnotator, language: 'en' }, claim).run();
      const layer = root.querySelector('pinmark-annotator')!.shadowRoot!;
      layer.querySelector('.media img')!.dispatchEvent(new Event('load'));
      layer.querySelector<HTMLElement>('[aria-label="Export"]')!.click();
      return layer.querySelector('.menu')!.textContent;
    };

    it('reach the frame of the annotator, which warns about them', async () => {
      expect(await mounted({ uninspectableRects: UNCHECKED })).toMatchObject({
        uninspectableRects: UNCHECKED,
        redactionMasks: CLAIM.sensitiveRects,
      });
      root.replaceChildren();
      expect(await menu({ uninspectableRects: UNCHECKED })).toContain(WARNING);
    });

    it.each([
      ['an empty list', { uninspectableRects: [] }],
      ['no list', {}],
    ])('are not mentioned for %s', async (_name, extra) => {
      expect(await mounted(extra)).not.toHaveProperty('uninspectableRects');
      root.replaceChildren();
      expect(await menu(extra)).not.toContain(WARNING);
    });

    it('stop the canvas when the list is malformed', async () => {
      const claim = { ...CLAIM, uninspectableRects: [{ x: -1, y: 0, w: 1, h: 1 }] };
      const { run, mount } = setup({}, { 'claim-capture': claim });
      await run();
      expect(mount).not.toHaveBeenCalled();
    });
  });

  it('resolves elements through the service worker and checks the answer', async () => {
    const dom = { status: 'cross_origin_iframe', iframeHost: 'a.example' };
    const ask = async (reply: unknown) => {
      const { run, options, sent } = setup({}, { 'resolve-dom': reply });
      await run();
      const { pluginHost, initialSession } = options();
      let session = addItem(initialSession!, { shape: PIN, comment: 'x' });
      const itemId = session.items[0]!.id;
      const commit = (next: AnnotationSession) => void (session = next);
      await pluginHost.enrichItem({ itemId, getSession: () => session, commit });
      expect(sent.at(-1)).toEqual({ type: 'resolve-dom', captureId: ID, shape: PIN });
      return session.items[0]!.enrichment.dom;
    };
    expect(await ask({ ok: true, dom })).toEqual(dom);
    expect(await ask({ ok: true, dom: { ...dom, html: '<b>' } })).toMatchObject({
      status: 'unavailable',
    });
  });

  it('shows the real annotator, and asks before its annotations are lost', async () => {
    const { run, sent } = setup({ mountAnnotator, language: 'en' });
    await run();
    const layer = root.querySelector('pinmark-annotator')!.shadowRoot!;
    const click = (label: string) =>
      [...layer.querySelectorAll('button')]
        .find((b) => [b.textContent, b.getAttribute('aria-label')].includes(label))!
        .click();
    layer.querySelector('.media img')!.dispatchEvent(new Event('load'));
    for (const type of ['pointerdown', 'pointerup']) {
      layer.querySelector('.surface')!.dispatchEvent(
        new PointerEvent(type, { clientX: 100, clientY: 100, isPrimary: true, pointerId: 1 }),
      );
    }
    const field = layer.querySelector('textarea')!;
    field.value = 'too close';
    field.dispatchEvent(new Event('input'));
    click('Save annotation');
    click('Close annotator');
    await new Promise((resolve) => setTimeout(resolve));
    expect(sent.map(({ type }) => type)).not.toContain('close-canvas');
    click('Discard');
    // The stored draft is cleared first.
    await vi.waitFor(() => expect(sent.at(-1)).toEqual({ type: 'close-canvas', captureId: ID }));
  });

  it('closes through the service worker', async () => {
    const { run, options, sent } = setup();
    await run();
    options().onClose?.('sent');
    expect(sent.at(-1)).toEqual({ type: 'close-canvas', captureId: ID });
  });

  it('stores as for someone who never switched the history on, and reports nothing about it', async () => {
    const storage = async (plugins: Settings['plugins']) => {
      const historyStore = createIndexedDbStore({ dbName: 'canvas-unused' });
      const { run, options } = setup({ historyStore, settings: { load: async () => ({ plugins }) } });
      await run();
      return options().pluginHost.list('storage').map(({ id }) => id);
    };
    expect(await storage({})).toEqual(['memory-only']);
    expect(await storage({ 'indexeddb-history': { enabled: true } })).toEqual(['memory-only']);
    expect(text()).not.toContain('indexeddb-history');
    expect((await indexedDB.databases()).map(({ name }) => name)).not.toContain('canvas-unused');
  });

  it('names plugins that could not start', async () => {
    const { run } = setup({
      settings: {
        load: async () => ({ plugins: { 'webhook-multipart': { enabled: true } } }),
      },
    });
    await run();
    expect(text()).toContain('webhook-multipart：设置不完整');
  });

  it('gets images through the service worker', async () => {
    const { run, options, sent, take } = setup({}, { 'fetch-image': { ok: true, imageId: IMAGE } });
    await run();
    const target = document.createElement('img');
    const url = `${location.origin}/a.png`;
    const values = { complete: true, naturalWidth: 9, naturalHeight: 9, currentSrc: url };
    for (const [key, value] of Object.entries(values)) Object.defineProperty(target, key, { value });
    const { frame } = await options().pluginHost.capture(target);
    expect(sent.at(-1)).toEqual({ type: 'fetch-image', captureId: ID, url });
    expect(take).toHaveBeenLastCalledWith(IMAGE);
    expect(frame.asset).toMatchObject({ kind: 'blob', mime: 'image/png' });
  });
});

describe('languages', () => {
  const HAN = /[\u4e00-\u9fff]/;
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['en', 'en', 'Loading screenshot…', 'Visible area only'],
    ['zh', 'zh-CN', '正在读取截图…', '仅当前屏'],
  ] as const)('speaks %s around a layer that speaks the same', async (language, locale, loading, note) => {
    const { run, options } = setup({ language });
    const work = run();
    expect(text()).toBe(loading);
    await work;
    expect(text()).toBe(note);
    expect(document.documentElement.lang).toBe(locale);
    expect(options().language).toBe(language);
  });

  it.each([
    ['zh-TW', 'zh'],
    ['fr', 'en'],
  ])('goes by the browser when nothing else is said (%s)', async (browser, language) => {
    vi.stubGlobal('navigator', { language: browser });
    const { run, options } = setup({ language: undefined });
    await run();
    expect(options().language).toBe(language);
  });

  it('names in English what could not start', async () => {
    const load = async () => ({ plugins: { 'webhook-multipart': { enabled: true } } });
    await setup({ language: 'en', settings: { load } }).run();
    expect(text()).toBe(
      'Visible area only; webhook-multipart: settings incomplete, check the extension options',
    );
  });

  it.each<[string, Partial<CanvasDeps>, Record<string, unknown>, string]>([
    ['a wrong address', { captureId: 'x' }, {}, 'The screenshot was not found. Start again from the toolbar icon.'],
    [
      'a claim that is refused',
      {},
      { 'claim-capture': { ok: false, error: 'claim-rejected' } },
      'This screenshot was opened already or has expired. The annotator closes by itself. Start again.',
    ],
    [
      'a layer that cannot be mounted',
      { mountAnnotator: () => { throw new Error('broken'); } },
      {},
      'The screenshot could not be loaded. Close and try again.Close',
    ],
  ])('explains %s in English', async (_name, over, replies, said) => {
    await setup({ language: 'en', ...over }, replies).run();
    expect(text()).toBe(said);
    expect(text()).not.toMatch(HAN);
  });
});

describe('failures', () => {
  const button = () => root.querySelector('button');

  it.each([null, '', 'x', `${ID}0`])('explains a wrong address (%s)', async (captureId) => {
    const { run, sent } = setup({ captureId });
    await run();
    expect(text()).toContain('没有找到对应的截图');
    expect(sent).toEqual([]);
  });

  it.each([
    ['rejected', { 'claim-capture': { ok: false, error: 'claim-rejected' } }],
    ['malformed', { 'claim-capture': { ok: true } }],
  ])('touches no pixels when the claim is %s', async (_name, replies) => {
    const { run, take, mount } = setup({}, replies);
    await run();
    expect(text()).toContain('已经被领取或已过期');
    expect(take).not.toHaveBeenCalled();
    expect(mount).not.toHaveBeenCalled();
  });

  it('offers to close when the screenshot is gone', async () => {
    const { run, take, sent } = setup();
    take.mockResolvedValue(undefined);
    await run();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('没有读取成功');
    button()?.click();
    expect(sent.at(-1)).toEqual({ type: 'close-canvas', captureId: ID });
  });

  it('offers to close when the annotator cannot be mounted', async () => {
    const mountAnnotator = () => {
      throw new Error('broken');
    };
    await setup({ mountAnnotator }).run();
    expect(root.querySelector('.canvas-container')).toBeNull();
    expect(button()?.textContent).toBe('关闭');
  });
});
