import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeChrome } from '../../test/fake-chrome.js';
import { fakeChrome, PAGE_REPORT, PNG, RECHECKED, TAB, UNCHECKED } from '../../test/fake-chrome.js';
import type { PixelStore } from '../pixel-store.js';
import { createPixelStore } from '../pixel-store.js';
import { isClaimReply } from '../messaging/messages.js';
import {
  BLOCKED_PAGE,
  CLEANUP_ALARM,
  COMMAND,
  createBackground,
  MENU_ID,
} from './background.js';
import { CLAIMED_TTL_MS, UNCLAIMED_TTL_MS } from './capture-index.js';

const START = 1_000_000;
const PIN = { kind: 'pin', pointPct: { x: 50, y: 50 } };
const tab = { id: TAB } as chrome.tabs.Tab;

let fake: FakeChrome;
let pixels: PixelStore;
let time: number;
let databases = 0;
let mountReply: unknown;

const start = (extra: Partial<Parameters<typeof createBackground>[0]> = {}) => {
  const deps = { chrome: fake.chrome, pixels, now: () => time };
  const background = createBackground({ ...deps, ...extra });
  background.register();
  return background;
};

const canvas = (documentId = 'canvas-1', over: object = {}) =>
  ({
    id: 'ext-id',
    url: 'chrome-extension://ext-id/canvas.html?c=x',
    tab: { id: TAB },
    documentId,
    ...over,
  }) as chrome.runtime.MessageSender;

const sentTypes = () => fake.api.tabs.sendMessage.mock.calls.map(([, message]) => message.type);
const stored = () => fake.api.storage.session.data.size;

async function captured(background = start()) {
  const outcome = await background.annotate(tab);
  if (outcome.status !== 'mounted') throw new Error(JSON.stringify(outcome));
  return outcome.captureId;
}

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  fake = fakeChrome();
  pixels = createPixelStore(`test-${databases++}`);
  time = START;
  mountReply = { ok: true };
  fake.api.tabs.sendMessage.mockImplementation(async (_tab, message) => {
    if (message.type === 'prepare-capture') return structuredClone(PAGE_REPORT);
    if (message.type === 'recheck-capture') return { ok: true, sensitiveRects: RECHECKED };
    if (message.type === 'mount-canvas') return mountReply;
    if (message.type === 'resolve-dom-at') return { ok: true, dom: { status: 'detached' } };
    return { ok: true };
  });
});

describe('capture', () => {
  it('stores the pixels, prepares the page first and mounts the canvas last', async () => {
    const order: string[] = [];
    const answer = fake.api.tabs.sendMessage.getMockImplementation()!;
    fake.api.tabs.sendMessage.mockImplementation((id, message, options) => {
      order.push(message.type);
      return answer(id, message, options);
    });
    const shoot = fake.api.tabs.captureVisibleTab.getMockImplementation()!;
    fake.api.tabs.captureVisibleTab.mockImplementation(() => {
      order.push('screenshot');
      return shoot();
    });
    const captureId = await captured();
    expect(order).toEqual([
      'prepare-capture',
      'screenshot',
      'recheck-capture',
      'mount-canvas',
    ]);
    expect(fake.api.tabs.captureVisibleTab).toHaveBeenCalledWith(1, { format: 'png' });
    expect(fake.api.tabs.sendMessage.mock.calls[0]?.[2]).toEqual({ documentId: 'doc-1' });
    const blob = await pixels.take(captureId);
    expect([...new Uint8Array(await blob!.arrayBuffer())]).toEqual([...PNG]);
  });

  it('hands out geometry with the fractional viewport and the measured zoom', async () => {
    const background = start();
    const captureId = await captured(background);
    const claim = await background.handleMessage({ type: 'claim-capture', captureId }, canvas());
    expect(claim).toMatchObject({
      ok: true,
      surface: {
        kind: 'viewport',
        geometry: {
          bitmapW: 2880,
          bitmapH: 1724,
          cssRect: { x: 0, y: 0, w: 1309.09, h: 783.636 },
        },
        scrollY: 120.5,
      },
      // The areas found after the screenshot, not the ones from before it.
      sensitiveRects: RECHECKED,
      environment: { pageZoom: 1.25 },
    });
  });

  it('keeps no browser details when they are switched off', async () => {
    const plugins = { 'env-context': { enabled: false } };
    await fake.chrome.storage.local.set({ settings: { version: 1, plugins } });
    const background = start();
    const captureId = await captured(background);
    const claim = await background.handleMessage({ type: 'claim-capture', captureId }, canvas());
    expect(claim).toMatchObject({ ok: true });
    expect(claim).not.toHaveProperty('environment');
  });

  const during = (change: () => void) => {
    const shoot = fake.api.tabs.captureVisibleTab.getMockImplementation()!;
    fake.api.tabs.captureVisibleTab.mockImplementation(async () => {
      change();
      return shoot();
    });
  };

  it.each([
    ['a switch to another tab', () => fake.switchTo(8)],
    [
      'a switch away and back',
      () => {
        fake.switchTo(8);
        fake.switchTo(TAB);
      },
    ],
    ['a reload', () => fake.navigate(TAB, 'doc-2')],
    ['a new document without any event', () => void (fake.state.documentId = 'doc-2')],
    ['a navigation that keeps the document', () => fake.navigate(TAB, 'doc-1')],
  ])('drops the frame after %s', async (_name, change) => {
    during(change);
    const put = vi.spyOn(pixels, 'put');
    expect(await start().annotate(tab)).toEqual({ status: 'discarded', reason: 'page-changed' });
    expect(put).not.toHaveBeenCalled();
    expect(stored()).toBe(0);
    expect(sentTypes()).toEqual(['prepare-capture', 'recheck-capture', 'show-notice']);
    expect(fake.api.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: TAB, text: '!' });
  });

  it('ignores title changes and background tabs that load', async () => {
    during(() => {
      fake.listeners.updated.emit(TAB, { title: 'New' });
      fake.navigate(8, 'other');
    });
    expect(await start().annotate(tab)).toMatchObject({ status: 'mounted' });
  });

  it('does not shoot when the tab is no longer in front', async () => {
    fake.state.active = 8;
    expect(await start().annotate(tab)).toMatchObject({ status: 'discarded' });
    expect(fake.api.tabs.captureVisibleTab).not.toHaveBeenCalled();
  });

  it.each([
    ['pinch-zoom', { status: 'discarded', reason: 'pinch-zoom' }],
    ['scan-failed', { status: 'discarded', reason: 'scan-failed' }],
    ['already-open', { status: 'already-open' }],
  ])('stops when the page answers %s', async (error, outcome) => {
    fake.api.tabs.sendMessage.mockResolvedValueOnce({ ok: false, error });
    expect(await start().annotate(tab)).toEqual(outcome);
    expect(fake.api.tabs.captureVisibleTab).not.toHaveBeenCalled();
  });

  it('refuses a malformed page report', async () => {
    fake.api.tabs.sendMessage.mockResolvedValueOnce({ ...PAGE_REPORT, extra: 1 });
    expect(await start().annotate(tab)).toEqual({ status: 'discarded', reason: 'capture-failed' });
    expect(fake.api.tabs.captureVisibleTab).not.toHaveBeenCalled();
  });

  it.each([
    ['fails', async () => ({ ok: false, error: 'scan-failed' })],
    ['is malformed', async () => ({ ok: true })],
    ['gets no answer', async () => Promise.reject(new Error('no receiver'))],
  ])('stores nothing when the second scan for sensitive areas %s', async (_name, reply) => {
    const answer = fake.api.tabs.sendMessage.getMockImplementation()!;
    fake.api.tabs.sendMessage.mockImplementation((id, message, options) =>
      message.type === 'recheck-capture' ? reply() : answer(id, message, options),
    );
    const put = vi.spyOn(pixels, 'put');
    expect(await start().annotate(tab)).toEqual({ status: 'discarded', reason: 'scan-failed' });
    expect(put).not.toHaveBeenCalled();
    expect(stored()).toBe(0);
  });

  it('cleans up when the canvas cannot be mounted', async () => {
    mountReply = { ok: false, error: 'not-prepared' };
    const remove = vi.spyOn(pixels, 'remove');
    expect(await start().annotate(tab)).toEqual({ status: 'discarded', reason: 'capture-failed' });
    expect(stored()).toBe(0);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await pixels.purge(Infinity)).toBe(0);
  });

  it('reports pages that do not allow scripts on the icon', async () => {
    fake.api.scripting.executeScript.mockRejectedValue(new Error('Cannot access chrome://'));
    expect(await start().annotate(tab)).toEqual({ status: 'not-allowed' });
    expect(fake.api.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: TAB, text: '!' });
  });

  it.each([
    ['opens', async () => undefined],
    // Chrome before 127, or the window is not in front.
    ['cannot open', async () => Promise.reject(new Error('Failed to open popup.'))],
  ])('leaves no popup on the icon when the explanation %s', async (_name, openPopup) => {
    fake.api.scripting.executeScript.mockRejectedValue(new Error('Cannot access chrome://'));
    fake.api.action.openPopup.mockImplementation(openPopup);
    expect(await start().annotate(tab)).toEqual({ status: 'not-allowed' });
    expect(fake.api.action.openPopup).toHaveBeenCalledTimes(1);
    expect(fake.api.action.setPopup.mock.calls.map(([details]) => details)).toEqual([
      { tabId: TAB, popup: BLOCKED_PAGE },
      { tabId: TAB, popup: '' },
    ]);
  });

  it('shows no explanation on a page that can be annotated', async () => {
    await captured();
    expect(fake.api.action.openPopup).not.toHaveBeenCalled();
  });

  it('runs one capture per tab at a time', async () => {
    const background = start();
    const outcomes = await Promise.all([background.annotate(tab), background.annotate(tab)]);
    expect(outcomes.map((o) => o.status)).toEqual(['mounted', 'busy']);
    expect(await background.annotate(undefined)).toEqual({ status: 'not-allowed' });
  });
});

describe('triggers', () => {
  it.each([
    ['icon', () => fake.listeners.clicked.emit(tab), 1],
    ['shortcut', () => fake.listeners.command.emit(COMMAND, tab), 1],
    ['menu', () => fake.listeners.menu.emit({ menuItemId: MENU_ID }, tab), 1],
    ['another command', () => fake.listeners.command.emit('other', tab), 0],
    ['another menu', () => fake.listeners.menu.emit({ menuItemId: 'other' }, tab), 0],
  ])('%s', async (_name, trigger, times) => {
    start();
    trigger();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.api.tabs.captureVisibleTab).toHaveBeenCalledTimes(times);
  });

  it('creates the menu on install', () => {
    start();
    fake.listeners.installed.emit({ reason: 'update' });
    expect(fake.api.contextMenus.create).toHaveBeenCalledWith(
      expect.objectContaining({ id: MENU_ID }),
      expect.any(Function),
    );
  });

  const EN_WORDS = ['Annotate the visible area with pinmark', 'Annotate with pinmark (visible area only)'];
  const ZH_WORDS = ['用 pinmark 标注当前屏', '用 pinmark 标注（仅当前屏）'];

  it.each([
    ['en', 'zh-CN', ...EN_WORDS],
    ['zh_CN', 'en-US', ...ZH_WORDS],
    // No folder for it, so the browser takes the default one.
    ['zh_TW', 'zh-TW', ...EN_WORDS],
  ])('names the menu and the icon in the language of the manifest (%s)', async (locale, first, menu, title) => {
    fake.state.locale = locale;
    // What the user reads web pages in is not what the browser itself speaks.
    vi.stubGlobal('navigator', { language: first });
    const background = start();
    // Until a tab gets a title of its own, the icon has the one of the manifest.
    expect(fake.api.action.setTitle).not.toHaveBeenCalled();
    fake.listeners.installed.emit({ reason: 'update' });
    expect(fake.api.contextMenus.create).toHaveBeenCalledWith(
      expect.objectContaining({ id: MENU_ID, title: menu }),
      expect.any(Function),
    );
    await background.annotate(tab);
    expect(fake.api.action.setTitle).toHaveBeenLastCalledWith({ tabId: TAB, title });
  });

  it('makes the menu again when the browser starts, which may speak another language by then', () => {
    fake.state.locale = 'zh_CN';
    start();
    fake.listeners.startup.emit();
    // The one of the last run is still there, in the words of that run.
    expect(fake.api.contextMenus.removeAll).toHaveBeenCalledOnce();
    expect(fake.api.contextMenus.create.mock.calls.map(([menu]) => menu.title)).toEqual([ZH_WORDS[0]]);
  });

  it('says on the icon, in that language, why nothing opened', async () => {
    fake.api.scripting.executeScript.mockRejectedValue(new Error('Cannot access chrome://'));
    for (const [language, title] of [
      ['en', 'This page cannot be annotated. Switch to a regular web page and try again.'],
      ['zh', '这个页面不能标注，请换到普通网页再试'],
    ] as const) {
      await start({ language }).annotate(tab);
      expect(fake.api.action.setTitle).toHaveBeenLastCalledWith({ tabId: TAB, title });
    }
  });

  it('says on the icon, in that language, that the screenshot failed', async () => {
    fake.api.tabs.captureVisibleTab.mockRejectedValue(new Error('no'));
    for (const [language, title] of [
      ['en', 'The screenshot did not work. Try again.'],
      ['zh', '这次截屏没有成功，请再试一次'],
    ] as const) {
      await start({ language }).annotate(tab);
      expect(fake.api.action.setTitle).toHaveBeenLastCalledWith({ tabId: TAB, title });
    }
  });

  it.each([
    ['install', [[{ url: 'chrome-extension://ext-id/welcome.html' }]]],
    ['update', []],
    ['chrome_update', []],
  ])('opens the welcome page for a new user only (%s)', (reason, calls) => {
    start();
    fake.listeners.installed.emit({ reason });
    expect(fake.api.tabs.create.mock.calls).toEqual(calls);
  });
});

describe('claims', () => {
  const claim = (captureId: string) => ({ type: 'claim-capture', captureId });

  it('succeeds once, even for the same frame', async () => {
    const background = start();
    const captureId = await captured(background);
    expect(await background.handleMessage(claim(captureId), canvas())).toMatchObject({ ok: true });
    for (const sender of [canvas('canvas-2'), canvas()]) {
      expect(await background.handleMessage(claim(captureId), sender)).toEqual({
        ok: false,
        error: 'claim-rejected',
      });
    }
    expect(sentTypes()).toContain('canvas-claimed');
  });

  it('lets one of two simultaneous claims win', async () => {
    const background = start();
    const captureId = await captured(background);
    const replies = await Promise.all(
      ['canvas-1', 'canvas-2'].map((id) => background.handleMessage(claim(captureId), canvas(id))),
    );
    expect(replies.map((r) => (r as { ok: boolean }).ok)).toEqual([true, false]);
  });

  it.each([
    ['another tab', { tab: { id: 8 } }],
    ['an expired capture', {}, UNCLAIMED_TTL_MS],
  ])('rejects %s', async (_name, over, later = 0) => {
    const background = start();
    const captureId = await captured(background);
    time += later;
    expect(await background.handleMessage(claim(captureId), canvas('canvas-1', over))).toEqual({
      ok: false,
      error: 'claim-rejected',
    });
  });

  it.each([
    ['another extension', { id: 'other' }],
    ['a page', { url: 'https://evil.example/canvas.html' }],
    ['another extension page', { url: 'chrome-extension://ext-id/options.html' }],
    ['a frame without a tab', { tab: undefined }],
    ['a frame without a document', { documentId: undefined }],
  ])('does not answer %s', async (_name, over) => {
    const background = start();
    const captureId = await captured(background);
    expect(
      await background.handleMessage(claim(captureId), canvas('canvas-1', over)),
    ).toBeUndefined();
  });
});

describe('areas that could not be checked', () => {
  const recheckWith = (extra: object) => {
    const answer = fake.api.tabs.sendMessage.getMockImplementation()!;
    fake.api.tabs.sendMessage.mockImplementation(async (id, message, options) =>
      message.type === 'recheck-capture'
        ? { ok: true, sensitiveRects: RECHECKED, ...extra }
        : answer(id, message, options),
    );
  };
  const claim = async (background: ReturnType<typeof start>, captureId: string) => {
    const reply = await background.handleMessage({ type: 'claim-capture', captureId }, canvas());
    expect(isClaimReply(reply)).toBe(true);
    return reply;
  };
  const everythingStored = () => JSON.stringify([...fake.api.storage.session.data]);

  it('reach the canvas that claims the capture', async () => {
    recheckWith({ uninspectableRects: UNCHECKED });
    const background = start();
    const reply = await claim(background, await captured(background));
    expect(reply).toMatchObject({ sensitiveRects: RECHECKED, uninspectableRects: UNCHECKED });
  });

  it.each([
    ['an empty list', { uninspectableRects: [] }],
    ['no list', {}],
  ])('are left out for %s', async (_name, extra) => {
    recheckWith(extra);
    const background = start();
    const reply = await claim(background, await captured(background));
    expect(reply).toMatchObject({ ok: true });
    expect(reply).not.toHaveProperty('uninspectableRects');
  });

  it('stay with their own capture when the service worker restarts', async () => {
    const other = [{ x: 1, y: 2, w: 3, h: 4 }];
    recheckWith({ uninspectableRects: UNCHECKED });
    const first = await captured();
    recheckWith({ uninspectableRects: other });
    const second = await captured();
    recheckWith({});
    const third = await captured();

    const restarted = start();
    expect(await claim(restarted, first)).toMatchObject({ uninspectableRects: UNCHECKED });
    expect(await claim(restarted, second)).toMatchObject({ uninspectableRects: other });
    expect(await claim(restarted, third)).not.toHaveProperty('uninspectableRects');
  });

  it('discard the capture when the page sends a malformed list', async () => {
    recheckWith({ uninspectableRects: [{ x: 0, y: 0, w: 101, h: 1 }] });
    expect(await start().annotate(tab)).toEqual({ status: 'discarded', reason: 'scan-failed' });
    expect(stored()).toBe(0);
  });

  it('are gone with a capture that is discarded after it was stored', async () => {
    recheckWith({ uninspectableRects: UNCHECKED });
    const written = vi.fn();
    const answer = fake.api.tabs.sendMessage.getMockImplementation()!;
    fake.api.tabs.sendMessage.mockImplementation((id, message, options) => {
      if (message.type === 'mount-canvas') written(everythingStored());
      return answer(id, message, options);
    });
    mountReply = { ok: false, error: 'not-prepared' };
    expect(await start().annotate(tab)).toMatchObject({ status: 'discarded' });
    // It was there, so its absence now means something.
    expect(written).toHaveBeenCalledWith(expect.stringContaining('uninspectableRects'));
    expect(everythingStored()).not.toContain('uninspectableRects');
  });

  it('are gone with a capture that turns out to be of another page', async () => {
    recheckWith({ uninspectableRects: UNCHECKED });
    const shoot = fake.api.tabs.captureVisibleTab.getMockImplementation()!;
    fake.api.tabs.captureVisibleTab.mockImplementationOnce(async () => {
      fake.navigate(TAB, 'doc-2');
      return shoot();
    });
    const background = start();
    expect(await background.annotate(tab)).toMatchObject({ reason: 'page-changed' });
    expect(everythingStored()).toBe('[]');
    recheckWith({});
    const reply = await claim(background, await captured(background));
    expect(reply).not.toHaveProperty('uninspectableRects');
  });
});

describe('restart of the service worker', () => {
  it('still knows the owner and the claim from storage', async () => {
    const captureId = await captured();
    const second = start();
    const claim = { type: 'claim-capture', captureId };
    expect(await second.handleMessage(claim, canvas())).toMatchObject({ ok: true });

    const third = start();
    expect(await third.handleMessage(claim, canvas('canvas-2'))).toMatchObject({ ok: false });
    const resolve = { type: 'resolve-dom', captureId, shape: PIN };
    expect(await third.handleMessage(resolve, canvas())).toEqual({
      ok: true,
      dom: { status: 'detached' },
    });
    expect(await third.handleMessage(resolve, canvas('canvas-2'))).toEqual({
      ok: false,
      error: 'not-owner',
    });
  });
});

describe('requests of the owner', () => {
  async function owner(extra: Partial<Parameters<typeof createBackground>[0]> = {}) {
    const background = start(extra);
    const captureId = await captured(background);
    await background.handleMessage({ type: 'claim-capture', captureId }, canvas());
    const ask = (message: object) => background.handleMessage({ captureId, ...message }, canvas());
    return { background, captureId, ask };
  }

  it('asks the captured document and leaves its own world alone by default', async () => {
    const { ask, captureId } = await owner();
    fake.state.documentId = 'doc-2';
    await ask({ type: 'resolve-dom', shape: PIN });
    expect(fake.api.tabs.sendMessage).toHaveBeenLastCalledWith(
      TAB,
      { type: 'resolve-dom-at', captureId, shape: PIN },
      { documentId: 'doc-1' },
    );
    expect(fake.api.scripting.executeScript).not.toHaveBeenCalledWith(
      expect.objectContaining({ world: 'MAIN' }),
    );
  });

  describe('with source lookup on', () => {
    const MATCH = { tagName: 'button', cssSelector: '#buy', confidence: 'low' };
    const DOM = { status: 'matched', capturedAt: 1, matches: [MATCH, MATCH] };
    const SOURCE = { framework: 'svelte', filePath: 'src/Buy.svelte', line: 3, componentStack: [] };

    /** `run`: what the script in the page's world returns for the mark. */
    async function lookUp(run: (mark: string) => unknown) {
      fake.api.storage.local.data.set('settings', {
        plugins: { 'dom-hybrid-enricher': { config: { sourceLocation: true } } },
      });
      const { ask, captureId } = await owner();
      let mark = '';
      const answer = fake.api.tabs.sendMessage.getMockImplementation()!;
      fake.api.tabs.sendMessage.mockImplementation(async (id, message, options) => {
        if (message.type !== 'resolve-dom-at') return answer(id, message, options);
        mark = 'sourceMark' in message ? String(message.sourceMark) : '';
        return { ok: true, dom: DOM };
      });
      fake.api.scripting.executeScript.mockImplementation(async () => [
        { frameId: 0, documentId: 'doc-1', result: await run(mark) },
      ]);
      const reply = await ask({ type: 'resolve-dom', shape: PIN });
      const cleared = fake.api.tabs.sendMessage.mock.lastCall?.[1];
      expect(cleared).toEqual({ type: 'clear-source-mark', captureId, sourceMark: mark });
      return reply;
    }

    it('takes the source from the result of the script and gives it to the first match', async () => {
      const reply = await lookUp((mark) => JSON.stringify([[mark, SOURCE]]));
      const source = { framework: 'svelte', relativeFilePath: 'src/Buy.svelte', line: 3, componentStack: [] };
      expect(reply).toEqual({ ok: true, dom: { ...DOM, matches: [{ ...MATCH, source }, MATCH] } });
      expect(fake.api.scripting.executeScript).toHaveBeenLastCalledWith({
        target: { tabId: TAB, documentIds: ['doc-1'] },
        world: 'MAIN',
        files: ['source-bridge.js'],
      });
    });

    it.each([
      ['an unknown framework', (mark: string) => JSON.stringify([[mark, { framework: 'evil' }]])],
      ['the source of another mark', () => JSON.stringify([[crypto.randomUUID(), SOURCE]])],
      ['nonsense', () => 'click'],
      ['nothing', () => undefined],
      ['an error', () => Promise.reject(new Error('no access'))],
    ])('keeps the match when the script returns %s', async (_name, run) => {
      expect(await lookUp(run)).toEqual({ ok: true, dom: DOM });
    });
  });

  it.each([
    ['gone', () => Promise.reject(new Error('no receiver'))],
    [
      'lying',
      async () => ({ ok: true, dom: { status: 'unavailable', reason: 'x'.repeat(301) } }),
    ],
  ])('copes with a page that is %s', async (_name, reply) => {
    const { ask } = await owner();
    fake.api.tabs.sendMessage.mockImplementationOnce(reply);
    expect(await ask({ type: 'resolve-dom', shape: PIN })).toEqual({
      ok: false,
      error: 'page-unavailable',
    });
  });

  it('closes the canvas and forgets the capture', async () => {
    const { ask } = await owner();
    expect(await ask({ type: 'close-canvas' })).toEqual({ ok: true });
    expect(sentTypes().at(-1)).toBe('unmount-canvas');
    expect(stored()).toBe(0);
    expect(await ask({ type: 'resolve-dom', shape: PIN })).toMatchObject({ error: 'not-owner' });
  });

  it('rejects malformed messages', async () => {
    const { ask } = await owner();
    for (const bad of [{ type: 'close-canvas', extra: 1 }, { type: 'nope' }, {}]) {
      expect(await ask(bad)).toEqual({ ok: false, error: 'bad-message' });
    }
  });

  it('fetches an image without cookies and passes it on through the pixel store', async () => {
    const image = vi.fn<typeof fetch>(async () => new Response(new Uint8Array([1, 2, 3])));
    const { ask } = await owner({ fetch: image });
    const reply = (await ask({ type: 'fetch-image', url: 'https://cdn.example/a.png' })) as {
      imageId: string;
    };
    expect(image.mock.calls[0]?.[1]).toMatchObject({ credentials: 'omit' });
    const blob = await pixels.take(reply.imageId);
    expect([...new Uint8Array(await blob!.arrayBuffer())]).toEqual([1, 2, 3]);
  });

  it.each([
    ['file:///etc/passwd', 'unsupported-url'],
    ['chrome://settings', 'unsupported-url'],
    ['not a url', 'unsupported-url'],
    ['https://cdn.example/404', 'image-unavailable'],
    ['https://cdn.example/offline', 'image-unavailable'],
    ['https://cdn.example/huge', 'image-too-large'],
  ])('refuses %s', async (url, error) => {
    const { ask } = await owner({
      fetch: async (input) => {
        if (String(input).endsWith('offline')) throw new TypeError('Failed to fetch');
        if (String(input).endsWith('404')) return new Response('', { status: 404 });
        return new Response('x', { headers: { 'content-length': '99999999' } });
      },
    });
    expect(await ask({ type: 'fetch-image', url })).toEqual({ ok: false, error });
  });
});

describe('cleanup', () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 30));

  it('registers one alarm across restarts', async () => {
    start();
    await tick();
    start();
    await tick();
    expect(fake.api.alarms.create).toHaveBeenCalledTimes(1);
    expect(fake.api.alarms.create).toHaveBeenCalledWith(CLEANUP_ALARM, { periodInMinutes: 30 });
  });

  it('removes expired captures and history when the alarm fires', async () => {
    const history = { purgeExpired: vi.fn(async () => 1) };
    const background = start({ history });
    const captureId = await captured(background);
    fake.listeners.alarm.emit({ name: 'other' });
    time += UNCLAIMED_TTL_MS;
    await tick();
    expect(stored()).toBe(1);
    fake.listeners.alarm.emit({ name: CLEANUP_ALARM });
    await tick();
    expect(stored()).toBe(0);
    expect(await pixels.take(captureId)).toBeUndefined();
    expect(history.purgeExpired).toHaveBeenCalledWith(time);
  });

  it('removes pixels that no capture refers to, such as an image nobody collected', async () => {
    const background = start();
    await pixels.put('orphan', new Blob(['x']), time);
    time += UNCLAIMED_TTL_MS - 1;
    await background.cleanUp();
    expect(await pixels.purge(0)).toBe(0);
    time += 1;
    await background.cleanUp();
    expect(await pixels.take('orphan')).toBeUndefined();
  });

  it('keeps a claimed capture for a day', async () => {
    const background = start();
    const captureId = await captured(background);
    await background.handleMessage({ type: 'claim-capture', captureId }, canvas());
    time += CLAIMED_TTL_MS - 1;
    await background.cleanUp();
    expect(stored()).toBe(1);
    time += 1;
    await background.cleanUp();
    expect(stored()).toBe(0);
  });

  it('still purges the rest when one store fails', async () => {
    const purgeExpired = vi.fn(async () => Promise.reject(new Error('broken')));
    const background = start({ history: { purgeExpired } });
    await captured(background);
    time += UNCLAIMED_TTL_MS;
    await expect(background.cleanUp()).resolves.toBeUndefined();
    expect(stored()).toBe(0);
  });

  it('forgets the captures of a closed tab only', async () => {
    const captureId = await captured();
    fake.listeners.removed.emit(8);
    await tick();
    expect(stored()).toBe(1);
    fake.listeners.removed.emit(TAB);
    await tick();
    expect(stored()).toBe(0);
    expect(await pixels.take(captureId)).toBeUndefined();
  });
});
