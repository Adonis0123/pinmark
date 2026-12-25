// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isPageReport, isRecheckReply, MAX_UNINSPECTABLE_RECTS } from '../messaging/messages.js';
import type { PageDomPort } from '../ports.js';
import { CLAIM_TIMEOUT_MS, createPageAgent } from './agent.js';
import { HOST_ATTRIBUTE, topmostModal } from './overlay.js';
import { mergeRects } from './rects.js';
import { pickSource, readMarkedSources } from './source-bridge.js';
import { stringsFor } from '../strings.js';

const ID = '0b8f8a52-6f0e-4d0e-9a43-0f1a2b3c4d5e';
const OTHER = '1b8f8a52-6f0e-4d0e-9a43-0f1a2b3c4d5e';
const AREA = { x: 1, y: 2, w: 3, h: 4 };
/** Different from what `prepare` reports, to tell the two scans apart. */
const HIDDEN = { x: 5, y: 6, w: 7, h: 8 };
const PIN = { kind: 'pin', pointPct: { x: 1, y: 2 } } as const;
/** What the agent is told to speak here. */
const NOTICES = stringsFor('zh').notices;

const overlays = () => [...document.querySelectorAll<HTMLElement>(`[${HOST_ATTRIBUTE}]`)];
let roots: ShadowRoot[];
/** What the hit test returns; happy-dom has no layout. */
let hit: Element | null;

function setup(dom: Partial<PageDomPort> = {}) {
  const port = {
    prepare: vi.fn(() => ({
      snapshot: 'before' as unknown,
      sensitiveRects: [],
      uninspectableRects: [AREA],
    })),
    recheck: vi.fn(() => ({
      snapshot: 'after' as unknown,
      sensitiveRects: [AREA],
      uninspectableRects: [HIDDEN],
    })),
    resolveAt: vi.fn(async () => ({ status: 'detached' as const })),
    ...dom,
  };
  const agent = createPageAgent({
    window: window as unknown as Window,
    dom: port,
    canvasUrl: (id) => `about:blank#${id}`,
    language: 'zh',
  });
  const ask = (type: string, extra: object = {}) =>
    agent.handle({ type, captureId: ID, ...extra });
  const open = async () => {
    await ask('prepare-capture');
    await ask('recheck-capture');
    return ask('mount-canvas');
  };
  return { agent, port, ask, open };
}

beforeEach(() => {
  const { settings } = (window as unknown as { happyDOM: { settings: object } }).happyDOM;
  // The frames load about:blank only; without this each one prints a stack trace.
  Object.assign(settings, { disableIframePageLoading: false, enableIframePageLoading: true });
  roots = [];
  hit = null;
  document.body.innerHTML = '';
  document.title = 'Shop';
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init) {
    const root = attach.call(this, init);
    if (this.hasAttribute(HOST_ATTRIBUTE)) roots.push(root);
    return root;
  });
  Object.assign(HTMLElement.prototype, { showPopover: vi.fn() });
  Object.assign(document, { elementFromPoint: () => hit });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, 1309.09, 783.636),
  );
  Object.assign(window, { innerWidth: 1309, innerHeight: 783 });
  Object.defineProperty(window, 'visualViewport', { value: { scale: 1 }, configurable: true });
});

afterEach(() => {
  overlays().forEach((el) => el.remove());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('prepare-capture', () => {
  it('reports the fractional viewport and leaves no trace on the page', async () => {
    const before = document.documentElement.outerHTML;
    const report = await setup().ask('prepare-capture');
    expect(isPageReport(report)).toBe(true);
    expect(report).toMatchObject({
      metrics: { viewport: { w: 1309.09, h: 783.636 }, pageTitle: 'Shop' },
      environment: { title: 'Shop' },
    });
    expect(document.documentElement.outerHTML).toBe(before);
  });

  it('stays within the message limits on pages with huge titles', async () => {
    document.title = 'x'.repeat(5000);
    expect(isPageReport(await setup().ask('prepare-capture'))).toBe(true);
  });

  it('asks to reset a pinch zoom before anything else', async () => {
    Object.assign(window.visualViewport!, { scale: 1.5 });
    const { ask, port } = setup();
    expect(await ask('prepare-capture')).toEqual({ ok: false, error: 'pinch-zoom' });
    expect(port.prepare).not.toHaveBeenCalled();
  });

  it('cancels when sensitive areas cannot be found', async () => {
    const prepare = () => {
      throw new Error('broken page');
    };
    expect(await setup({ prepare }).ask('prepare-capture')).toEqual({
      ok: false,
      error: 'scan-failed',
    });
  });

  it('takes down notices and left-over overlays, then waits two frames before scanning', async () => {
    const { agent, ask, port } = setup();
    await agent.handle({ type: 'show-notice', code: 'page-changed' });
    const stale = document.createElement('div');
    stale.setAttribute(HOST_ATTRIBUTE, '');
    document.body.append(stale);
    expect(overlays()).toHaveLength(2);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => frames.push(run));
    const report = ask('prepare-capture');
    expect(overlays()).toEqual([]);
    for (const count of [1, 2]) {
      expect(port.prepare).not.toHaveBeenCalled();
      expect(frames).toHaveLength(count);
      frames[count - 1]!(0);
    }
    await report;
    expect(port.prepare).toHaveBeenCalledTimes(1);
  });

  it('goes on without animation frames in a background tab', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0);
    expect(await setup().ask('prepare-capture')).toMatchObject({ ok: true });
  });
});

describe('recheck-capture', () => {
  it('reports the areas found after the screenshot', async () => {
    const { ask, port } = setup();
    expect(await ask('recheck-capture')).toMatchObject({ ok: false });
    await ask('prepare-capture');
    expect(await ask('recheck-capture', { captureId: OTHER })).toMatchObject({ ok: false });
    expect(await ask('recheck-capture')).toEqual({
      ok: true,
      sensitiveRects: [AREA],
      uninspectableRects: [HIDDEN],
    });
    expect(port.recheck).toHaveBeenCalledWith('before');
  });

  it('stays within the message limits when much of the page cannot be checked', async () => {
    const uninspectableRects = Array.from({ length: 90 }, (_, x) => ({ x, y: 0, w: 1, h: 1 }));
    const { ask } = setup({
      recheck: () => ({ snapshot: 'after', sensitiveRects: [], uninspectableRects }),
    });
    await ask('prepare-capture');
    const reply = await ask('recheck-capture');
    expect(isRecheckReply(reply)).toBe(true);
    if (!isRecheckReply(reply)) return;
    expect(reply.uninspectableRects).toHaveLength(MAX_UNINSPECTABLE_RECTS);
    expect(reply.uninspectableRects?.at(-1)).toEqual({ x: 49, y: 0, w: 41, h: 1 });
  });

  it('fails when the areas cannot be found again', async () => {
    const recheck = () => {
      throw new Error('broken page');
    };
    const { ask } = setup({ recheck });
    await ask('prepare-capture');
    expect(await ask('recheck-capture')).toEqual({ ok: false, error: 'scan-failed' });
  });
});

describe('mount-canvas', () => {
  it('shows one frame above the page and keeps its root closed', async () => {
    const { open } = setup();
    expect(await open()).toEqual({ ok: true });
    const [host] = overlays();
    expect(host?.parentElement).toBe(document.documentElement);
    expect(host?.shadowRoot).toBeNull();
    expect(host?.popover).toBe('manual');
    expect(HTMLElement.prototype.showPopover).toHaveBeenCalledTimes(1);
    const frame = roots[0]?.querySelector('iframe');
    expect(frame?.getAttribute('src')).toContain(ID);
    expect(frame?.getAttribute('allow')).toBe('clipboard-write');
  });

  it('refuses a capture it did not prepare', async () => {
    const { ask } = setup();
    expect(await ask('mount-canvas')).toMatchObject({ ok: false });
    await ask('prepare-capture');
    expect(await ask('mount-canvas', { captureId: OTHER })).toMatchObject({ ok: false });
    expect(overlays()).toEqual([]);
  });

  it('keeps an open canvas when triggered again', async () => {
    const { open, ask } = setup();
    await open();
    expect(await ask('prepare-capture')).toEqual({ ok: false, error: 'already-open' });
    expect(overlays()).toHaveLength(1);
  });

  it('gives the page back when nobody claims the capture', async () => {
    const { ask } = setup();
    await ask('prepare-capture');
    vi.useFakeTimers();
    await ask('mount-canvas');
    const [host] = overlays();
    vi.advanceTimersByTime(CLAIM_TIMEOUT_MS - 1);
    expect(host?.isConnected).toBe(true);
    vi.advanceTimersByTime(1);
    expect(host?.isConnected).toBe(false);
    expect(roots.at(-1)?.textContent).toContain(NOTICES['canvas-failed']);
  });

  it('stays once claimed, and goes on unmount', async () => {
    const { ask } = setup();
    await ask('prepare-capture');
    vi.useFakeTimers();
    await ask('mount-canvas');
    await ask('canvas-claimed');
    vi.advanceTimersByTime(CLAIM_TIMEOUT_MS * 2);
    expect(overlays()).toHaveLength(1);
    expect(await ask('unmount-canvas', { captureId: OTHER })).toMatchObject({ ok: false });
    expect(await ask('unmount-canvas')).toEqual({ ok: true });
    expect(overlays()).toEqual([]);
  });
});

describe('notices', () => {
  it.each([
    ['en', 'en', 'The screenshot failed. Try again.'],
    ['zh', 'zh-CN', '截屏失败，请重试。'],
  ] as const)('speak %s, whatever the page speaks', async (language, locale, said) => {
    document.documentElement.lang = 'fr';
    const agent = createPageAgent({
      window: window as unknown as Window,
      dom: {} as PageDomPort,
      canvasUrl: () => 'about:blank',
      language,
    });
    await agent.handle({ type: 'show-notice', code: 'capture-failed' });
    const message = roots.at(-1)!.querySelector('[role=status]')!;
    expect(message.textContent).toBe(said);
    expect(message.getAttribute('lang')).toBe(locale);
  });
});

describe('modal dialogs', () => {
  /** `:modal` is unknown to happy-dom. */
  function modal(parent: ParentNode & Node = document.body): HTMLDialogElement {
    const dialog = document.createElement('dialog');
    dialog.matches = (selector) => selector === ':modal';
    parent.append(dialog);
    return dialog;
  }

  it('mounts inside the dialog that answers the hit test, not the last one', async () => {
    const top = modal();
    modal();
    const button = document.createElement('button');
    top.append(button);
    hit = button;
    await setup().open();
    expect(overlays()[0]?.parentElement).toBe(top);
  });

  it('finds a dialog inside an open shadow root', () => {
    const component = document.createElement('div');
    document.body.append(component);
    const root = component.attachShadow({ mode: 'open' });
    const dialog = modal(root);
    hit = component;
    Object.assign(root, { elementFromPoint: () => dialog });
    expect(topmostModal(document)).toBe(dialog);
  });

  it('ignores dialogs that are not modal', () => {
    hit = document.createElement('dialog');
    hit.matches = () => false;
    document.body.append(hit);
    expect(topmostModal(document)).toBeUndefined();
  });

  it('ends with a notice when the page closes the dialog', async () => {
    const dialog = modal();
    hit = dialog;
    await setup().open();
    hit = null;
    dialog.dispatchEvent(new Event('close'));
    expect(dialog.querySelector(`[${HOST_ATTRIBUTE}]`)).toBeNull();
    expect(roots.at(-1)?.textContent).toContain(NOTICES['dialog-closed']);
  });
});

describe('resolve-dom-at', () => {
  const request = { shape: PIN };

  it('takes the overlay out of hit testing only while resolving', async () => {
    const seen: string[] = [];
    const pointer = () => overlays()[0]!.style.getPropertyValue('pointer-events');
    const { open, ask, port } = setup({
      resolveAt: vi.fn<PageDomPort['resolveAt']>(async (_shape, { withOverlayHidden }) => {
        withOverlayHidden(() => seen.push(pointer()));
        seen.push(pointer());
        await withOverlayHidden(async () => {
          await Promise.resolve();
          seen.push(pointer());
        });
        return { status: 'detached' };
      }),
    });
    await open();
    expect(await ask('resolve-dom-at', request)).toEqual({ ok: true, dom: { status: 'detached' } });
    expect(seen).toEqual(['none', 'auto', 'none']);
    expect(pointer()).toBe('auto');
    expect(port.resolveAt).toHaveBeenCalledWith(
      PIN,
      { snapshot: 'after', withOverlayHidden: expect.any(Function) },
    );
  });

  it('marks the element for the source lookup only when asked, until told to stop', async () => {
    const button = document.body.appendChild(document.createElement('button'));
    Object.assign(button, { __svelte_meta: { loc: { file: 'src/Buy.svelte', line: 3, column: 0 } } });
    const { open, ask } = setup({
      resolveAt: async (_shape, { locateSource }) => {
        expect(locateSource?.(button)).toBeUndefined();
        return { status: 'detached' };
      },
    });
    await open();
    await ask('resolve-dom-at', request);
    expect(button.attributes).toHaveLength(0);
    await ask('resolve-dom-at', { ...request, sourceMark: OTHER });
    expect(pickSource(readMarkedSources(document), OTHER)).toMatchObject({
      filePath: 'src/Buy.svelte',
    });
    expect(await ask('clear-source-mark', { sourceMark: OTHER })).toEqual({ ok: true });
    expect(button.attributes).toHaveLength(0);
  });

  it('puts the overlay back after an error', async () => {
    const { open, ask } = setup({
      resolveAt: async (_shape, { withOverlayHidden }) =>
        withOverlayHidden(() => {
          throw new Error('broken');
        }),
    });
    await open();
    expect(await ask('resolve-dom-at', request)).toEqual({ ok: false, error: 'internal' });
    expect(overlays()[0]?.style.getPropertyValue('pointer-events')).toBe('auto');
  });

  it('answers only while its canvas is open', async () => {
    const { ask, port } = setup();
    expect(await ask('resolve-dom-at', request)).toEqual({ ok: false, error: 'not-open' });
    expect(port.resolveAt).not.toHaveBeenCalled();
  });
});

it('rejects malformed messages', async () => {
  const { agent } = setup();
  expect(await agent.handle({ type: 'unmount-canvas' })).toEqual({
    ok: false,
    error: 'bad-message',
  });
});

describe('mergeRects', () => {
  const rect = (x: number, y: number) => ({ x, y, w: 10, h: 10 });

  it('keeps lists within the limit as they are', () => {
    expect(mergeRects([], 2)).toEqual([]);
    expect(mergeRects([rect(0, 0), rect(50, 50)], 2)).toEqual([rect(0, 0), rect(50, 50)]);
  });

  it('covers the surplus instead of dropping it', () => {
    expect(mergeRects([rect(0, 0), rect(20, 30), rect(90, 60)], 2)).toEqual([
      rect(0, 0),
      { x: 20, y: 30, w: 80, h: 40 },
    ]);
  });
});
