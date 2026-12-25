import { sanitizeElementSource } from '@ua/browser';
import type { AnnotationShape, CaptureOwnership, DomEnrichment } from '@ua/core';
import { ENV_CONTEXT_PLUGIN_ID, isSameCaptureOwnership } from '@ua/core';
import type { SessionStorePort } from '@ua/plugins-builtin';
import type {
  CanvasRequest,
  Failure,
  NoticeCode,
  PageReport,
  PageRequest,
  ViewportSurface,
} from '../messaging/messages.js';
import {
  failure,
  isCanvasRequest,
  isDomReply,
  isDone,
  isFailure,
  isPageReport,
  isRecheckReply,
} from '../messaging/messages.js';
import { pickSource } from '../page/source-bridge.js';
import type { PixelStore } from '../pixel-store.js';
import { createSettingsStore } from '../settings.js';
import type { LanguageOption } from '../strings.js';
import { manifestLanguage, stringsFor } from '../strings.js';
import type { CaptureRecord, Claimant } from './capture-index.js';
import { createCaptureIndex, UNCLAIMED_TTL_MS } from './capture-index.js';
import { readPngSize } from './png.js';

export const COMMAND = 'annotate-tab';
export const MENU_ID = 'annotate-tab';
export const CLEANUP_ALARM = 'cleanup';
export const WELCOME_PAGE = 'welcome.html';
export const BLOCKED_PAGE = 'blocked.html';
/** Expiry times are 10 minutes and 24 hours, so a rare wake-up is enough. */
const CLEANUP_PERIOD_MIN = 30;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 15_000;

export type BackgroundDeps = {
  chrome: typeof chrome;
  pixels: PixelStore;
  /** Purged by the alarm even while the history plugin is off: old entries must still expire. */
  history?: Pick<SessionStorePort, 'purgeExpired'>;
  fetch?: typeof fetch;
  /** What the icon and the menu speak. Default: what the manifest speaks. */
  language?: LanguageOption;
  now?: () => number;
  idGen?: () => string;
};

export type CaptureOutcome =
  | { status: 'mounted'; captureId: string }
  | { status: 'busy' | 'already-open' | 'not-allowed' }
  | { status: 'discarded'; reason: NoticeCode };

type Target = { tabId: number; documentId: string };

export function createBackground(deps: BackgroundDeps) {
  const { chrome, pixels, history } = deps;
  const now = deps.now ?? Date.now;
  const idGen = deps.idGen ?? (() => crypto.randomUUID());
  const words = stringsFor(deps.language ?? manifestLanguage(chrome)).action;
  const index = createCaptureIndex(chrome.storage.session);
  const settings = createSettingsStore(chrome.storage.local);
  const capturing = new Set<number>();

  /**
   * Memory is enough for these counters: they are compared within one capture, and a capture does
   * not survive a restart of the service worker.
   */
  let activations = 0;
  const navigations = new Map<number, number>();
  const switchCount = (tabId: number) => activations + (navigations.get(tabId) ?? 0);

  const send = (target: Target, message: PageRequest): Promise<unknown> =>
    // Addressed by document: after a navigation nobody receives it and the call rejects.
    chrome.tabs.sendMessage(target.tabId, message, { documentId: target.documentId });

  /** Runs a script in the top frame and tells which document it ran in. */
  async function injectInto(
    tabId: number,
    script: { files: string[] } | { func: () => void },
  ): Promise<string> {
    const [frame] = await chrome.scripting.executeScript({ target: { tabId }, ...script });
    if (!frame?.documentId) throw new Error('The tab has no document');
    return frame.documentId;
  }

  async function ownership(
    captureId: string,
    tabId: number,
    documentId: string,
    count: () => number,
  ): Promise<CaptureOwnership> {
    const { windowId } = await chrome.tabs.get(tabId);
    const [active] = await chrome.tabs.query({ active: true, windowId });
    return { captureId, windowId, tabId: active?.id ?? -1, documentId, switchCount: count() };
  }

  async function discard(target: Target, reason: NoticeCode): Promise<CaptureOutcome> {
    await send(target, { type: 'show-notice', code: reason }).catch(() => undefined);
    await flag(target.tabId, words.failed);
    return { status: 'discarded', reason };
  }

  /** The toolbar icon is the only place to report to when the page itself is out of reach. */
  async function flag(tabId: number, title: string | undefined): Promise<void> {
    await Promise.allSettled([
      chrome.action.setBadgeText({ tabId, text: title === undefined ? '' : '!' }),
      chrome.action.setTitle({ tabId, title: title ?? words.title }),
    ]);
  }

  /**
   * Nothing can be drawn on such a page, but the popup of the icon belongs to the browser window.
   * Without it (Chrome before 127, a window in the background) the badge still tells.
   */
  async function refuse(tabId: number): Promise<void> {
    await flag(tabId, words.refused);
    try {
      await chrome.action.setPopup({ tabId, popup: BLOCKED_PAGE });
      await chrome.action.openPopup();
    } catch {
      // The badge is set already.
    } finally {
      // An icon that has a popup no longer reports clicks, so none may stay behind.
      await chrome.action.setPopup({ tabId, popup: '' }).catch(() => undefined);
    }
  }

  async function capture(tabId: number): Promise<CaptureOutcome> {
    const captureId = idGen();
    const countBefore = switchCount(tabId);
    let target: Target;
    try {
      target = { tabId, documentId: await injectInto(tabId, { files: ['page-agent.js'] }) };
    } catch {
      await refuse(tabId);
      return { status: 'not-allowed' };
    }

    let stored = false;
    try {
      const before = await ownership(captureId, tabId, target.documentId, () => countBefore);
      if (before.tabId !== tabId) return await discard(target, 'page-changed');

      const report = await send(target, { type: 'prepare-capture', captureId });
      if (isFailure(report)) {
        if (report.error === 'already-open') return { status: 'already-open' };
        const code = report.error === 'pinch-zoom' ? 'pinch-zoom' : 'scan-failed';
        return await discard(target, code);
      }
      if (!isPageReport(report)) return await discard(target, 'capture-failed');

      const dataUrl = await chrome.tabs.captureVisibleTab(before.windowId, { format: 'png' });
      // Asked for at once: the page may keep moving. Judged after the ownership check, which knows
      // the better reason when the page is gone.
      const recheck = send(target, { type: 'recheck-capture', captureId }).catch(() => undefined);
      const documentId = await injectInto(tabId, { func: () => undefined });
      const after = await ownership(captureId, tabId, documentId, () => switchCount(tabId));
      if (!isSameCaptureOwnership(before, after)) return await discard(target, 'page-changed');

      const rechecked = await recheck;
      if (!isRecheckReply(rechecked)) return await discard(target, 'scan-failed');

      const blob = await (await fetch(dataUrl)).blob();
      const { sensitiveRects, uninspectableRects = [] } = rechecked;
      const record: CaptureRecord = {
        ...(await describe(before, { ...report, sensitiveRects }, blob)),
        ...(uninspectableRects.length > 0 && { uninspectableRects }),
      };
      stored = true;
      await pixels.put(captureId, blob, record.createdAt);
      await index.add(record);
      const mounted = await send(target, { type: 'mount-canvas', captureId });
      if (!isDone(mounted)) throw new Error('The page refused the canvas');
      return { status: 'mounted', captureId };
    } catch {
      if (stored) await Promise.allSettled([index.remove(captureId), pixels.remove([captureId])]);
      return await discard(target, 'capture-failed');
    }
  }

  async function describe(
    owner: CaptureOwnership,
    { metrics, sensitiveRects, environment }: PageReport,
    blob: Blob,
  ): Promise<CaptureRecord> {
    const bitmap = await readPngSize(blob);
    const { viewport, ...page } = metrics;
    const surface: ViewportSurface = {
      kind: 'viewport',
      ...page,
      geometry: { bitmapW: bitmap.w, bitmapH: bitmap.h, cssRect: { x: 0, y: 0, ...viewport } },
    };
    const zoom = await chrome.tabs.getZoom(owner.tabId).catch(() => undefined);
    const { plugins } = await settings.load();
    return {
      ownership: owner,
      createdAt: now(),
      surface,
      sensitiveRects,
      ...(environment && plugins[ENV_CONTEXT_PLUGIN_ID]?.enabled !== false && {
        environment: { ...environment, ...(zoom !== undefined && zoom > 0 && { pageZoom: zoom }) },
      }),
      includeSource: plugins['dom-hybrid-enricher']?.config?.sourceLocation === true,
    };
  }

  /** Runs for a click on the icon, the shortcut or the menu; each grants `activeTab`. */
  async function annotate(tab: chrome.tabs.Tab | undefined): Promise<CaptureOutcome> {
    const tabId = tab?.id;
    if (tabId === undefined) return { status: 'not-allowed' };
    if (capturing.has(tabId)) return { status: 'busy' };
    capturing.add(tabId);
    try {
      await flag(tabId, undefined);
      return await capture(tabId);
    } finally {
      capturing.delete(tabId);
    }
  }

  function claimantOf(sender: chrome.runtime.MessageSender): Claimant | undefined {
    const page = sender.url?.replace(/[?#].*$/s, '');
    if (sender.id !== chrome.runtime.id || page !== chrome.runtime.getURL('/canvas.html')) {
      return undefined;
    }
    const tabId = sender.tab?.id;
    const { documentId } = sender;
    return tabId === undefined || !documentId ? undefined : { tabId, documentId };
  }

  const pageOf = ({ ownership: o }: CaptureRecord): Target => ({
    tabId: o.tabId,
    documentId: o.documentId,
  });

  /** Adds the source of the marked element, if the page's world can be reached and has one. */
  async function withSource(
    dom: DomEnrichment,
    { tabId, documentId }: Target,
    mark: string,
  ): Promise<DomEnrichment> {
    if (dom.status !== 'matched') return dom;
    const [match, ...others] = dom.matches;
    if (!match) return dom;
    try {
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId, documentIds: [documentId] },
        world: 'MAIN',
        files: ['source-bridge.js'],
      });
      const source = sanitizeElementSource(pickSource(frame?.result, mark));
      return source ? { ...dom, matches: [{ ...match, source }, ...others] } : dom;
    } catch {
      return dom;
    }
  }

  async function resolveDom(record: CaptureRecord, shape: AnnotationShape): Promise<object> {
    const target = pageOf(record);
    const { captureId } = record.ownership;
    const request = { type: 'resolve-dom-at', captureId, shape } as const;
    if (!record.includeSource) {
      const reply = await send(target, request).catch(() => undefined);
      return isDomReply(reply) ? reply : failure('page-unavailable');
    }
    const sourceMark = crypto.randomUUID();
    try {
      const reply = await send(target, { ...request, sourceMark }).catch(() => undefined);
      if (!isDomReply(reply)) return failure('page-unavailable');
      return { ok: true, dom: await withSource(reply.dom, target, sourceMark) };
    } finally {
      const done = { type: 'clear-source-mark', captureId, sourceMark } as const;
      await send(target, done).catch(() => undefined);
    }
  }

  /** Fetches without the page's CORS limits where the extension has access to that host. */
  async function fetchImage(address: string): Promise<{ ok: true; imageId: string } | Failure> {
    const url = URL.canParse(address) ? new URL(address) : undefined;
    if (!url || !/^https?:$/.test(url.protocol)) return failure('unsupported-url');
    try {
      const response = await (deps.fetch ?? fetch)(url.href, {
        credentials: 'omit',
        signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
      });
      if (!response.ok) return failure('image-unavailable');
      if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) {
        return failure('image-too-large');
      }
      const blob = await response.blob();
      if (blob.size > MAX_IMAGE_BYTES) return failure('image-too-large');
      const imageId = idGen();
      await pixels.put(imageId, blob, now());
      return { ok: true, imageId };
    } catch {
      return failure('image-unavailable');
    }
  }

  async function answer(request: CanvasRequest, by: Claimant): Promise<object> {
    const { captureId } = request;
    if (request.type === 'claim-capture') {
      const record = await index.claim(captureId, by, now());
      if (!record) return failure('claim-rejected');
      await send(pageOf(record), { type: 'canvas-claimed', captureId }).catch(() => undefined);
      const { surface, sensitiveRects, uninspectableRects, environment } = record;
      return {
        ok: true,
        surface,
        sensitiveRects,
        ...(uninspectableRects && { uninspectableRects }),
        ...(environment && { environment }),
      };
    }
    const record = await index.owned(captureId, by);
    if (!record) return failure('not-owner');
    switch (request.type) {
      case 'resolve-dom':
        return resolveDom(record, request.shape);
      case 'fetch-image':
        return fetchImage(request.url);
      case 'close-canvas':
        await send(pageOf(record), { type: 'unmount-canvas', captureId }).catch(() => undefined);
        await index.remove(captureId);
        return { ok: true };
    }
  }

  /** Undefined for senders that must not learn anything. */
  async function handleMessage(
    message: unknown,
    sender: chrome.runtime.MessageSender,
  ): Promise<object | undefined> {
    const by = claimantOf(sender);
    if (!by) return undefined;
    if (!isCanvasRequest(message)) return failure('bad-message');
    try {
      return await answer(message, by);
    } catch {
      return failure('internal');
    }
  }

  async function cleanUp(): Promise<void> {
    const at = now();
    await Promise.allSettled([
      index.purge(at).then((ids) => pixels.remove(ids)),
      pixels.purge(at - UNCLAIMED_TTL_MS),
      history?.purgeExpired(at),
    ]);
  }

  async function ensureAlarm(): Promise<void> {
    if (await chrome.alarms.get(CLEANUP_ALARM)) return;
    await chrome.alarms.create(CLEANUP_ALARM, { periodInMinutes: CLEANUP_PERIOD_MIN });
  }

  /** Call synchronously on start-up: Chrome drops events that have no listener by then. */
  function register(): void {
    chrome.action.onClicked.addListener((tab) => void annotate(tab));
    chrome.commands.onCommand.addListener((command, tab) => {
      if (command === COMMAND) void annotate(tab);
    });
    chrome.contextMenus.onClicked.addListener((info, tab) => {
      if (info.menuItemId === MENU_ID) void annotate(tab);
    });
    const createMenu = () =>
      chrome.contextMenus.removeAll(() => {
        chrome.contextMenus.create(
          {
            id: MENU_ID,
            title: words.menu,
            contexts: ['page', 'selection', 'link', 'image', 'video', 'audio', 'editable'],
          },
          // After an update of the browser both events come, and the second one finds the menu
          // made already. Reading the error keeps it out of the log.
          () => void chrome.runtime.lastError,
        );
      });
    // The browser keeps the menu over a restart, in the words it was made with, and its own
    // language changes only with a restart.
    chrome.runtime.onStartup.addListener(createMenu);
    chrome.runtime.onInstalled.addListener(({ reason }) => {
      createMenu();
      // Not after an update: nobody asked for a tab then.
      if (reason === 'install') {
        void chrome.tabs.create({ url: chrome.runtime.getURL(`/${WELCOME_PAGE}`) });
      }
    });
    chrome.tabs.onActivated.addListener(() => {
      activations++;
    });
    chrome.tabs.onUpdated.addListener((tabId, change) => {
      // Titles, icons and sound change all the time and do not mean another page.
      if (change.status !== 'loading' && change.url === undefined) return;
      navigations.set(tabId, (navigations.get(tabId) ?? 0) + 1);
    });
    chrome.tabs.onRemoved.addListener((tabId) => {
      navigations.delete(tabId);
      void index.removeTab(tabId).then((ids) => pixels.remove(ids));
    });
    chrome.alarms.onAlarm.addListener(({ name }) => {
      if (name === CLEANUP_ALARM) void cleanUp();
    });
    chrome.runtime.onMessage.addListener((message, sender, reply) => {
      void handleMessage(message, sender).then(reply);
      return true;
    });
    void ensureAlarm();
  }

  return { register, annotate, handleMessage, cleanUp };
}
