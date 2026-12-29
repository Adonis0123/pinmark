// @vitest-environment happy-dom
import { addItem, createSession } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hostWith, never } from '../test/helpers.js';
import {
  createDisplayMediaCapture,
  createDomHybridEnricher,
  isPageTarget,
  pageScreenshotDisplayMediaMeta,
} from './index.js';

class FakeOffscreenCanvas {
  constructor(
    readonly width: number,
    readonly height: number,
  ) {}
  getContext() {
    return {
      drawImage: vi.fn(),
    };
  }
  async convertToBlob({ type }: { type: string }) {
    return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type });
  }
}

function makeFakeStream(options: { handle?: string; width?: number; height?: number } = {}) {
  const stop = vi.fn();
  const track = {
    kind: 'video',
    stop,
    ...(options.handle !== undefined && {
      getCaptureHandle: () => ({ handle: options.handle }),
    }),
    getSettings: () => ({ width: options.width ?? 1000, height: options.height ?? 500 }),
  };
  const stream = {
    getVideoTracks: () => [track],
    getTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, stop };
}

function stubVideoPlayback(width = 1000, height = 500) {
  const origCreate = document.createElement.bind(document);
  return vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
    const el = origCreate(tagName);
    if (tagName.toLowerCase() === 'video') {
      let currentSrc: MediaProvider | null = null;
      Object.defineProperty(el, 'srcObject', {
        get: () => currentSrc,
        set: (val: MediaProvider | null) => {
          currentSrc = val;
        },
        configurable: true,
      });
      Object.defineProperty(el, 'videoWidth', { value: width, configurable: true });
      Object.defineProperty(el, 'videoHeight', { value: height, configurable: true });
      Object.defineProperty(el, 'readyState', { value: 4, configurable: true });
      Object.defineProperty(el, 'play', { value: vi.fn(async () => undefined), configurable: true });
      Object.defineProperty(el, 'pause', { value: vi.fn(), configurable: true });
    }
    return el;
  }) as typeof document.createElement);
}

let layout: Array<[Element, DOMRect]>;
let overlay: HTMLElement;

beforeEach(() => {
  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 500, configurable: true });
  Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
  Object.defineProperty(document.documentElement, 'clientWidth', {
    value: 1000,
    configurable: true,
  });
  Object.defineProperty(document.documentElement, 'clientHeight', {
    value: 500,
    configurable: true,
  });

  document.title = 'Checkout Page';
  document.body.innerHTML =
    '<button id="start">Start</button>' +
    '<button id="target">Target</button>' +
    '<input id="secret" type="password" value="hunter2" />' +
    '<pinmark-annotator></pinmark-annotator>';

  const startBtn = document.querySelector('#start')!;
  const targetBtn = document.querySelector('#target')!;
  const secretInput = document.querySelector('#secret')!;
  overlay = document.querySelector('pinmark-annotator')!;

  const full = new DOMRect(0, 0, 1000, 500);
  layout = [
    [overlay, full],
    [startBtn, new DOMRect(100, 100, 100, 50)],
    [targetBtn, new DOMRect(700, 300, 100, 50)],
    [secretInput, new DOMRect(200, 200, 200, 50)],
    [document.body, full],
    [document.documentElement, full],
  ];

  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return layout.find(([el]) => el === this)?.[1] ?? new DOMRect(0, 0, 1000, 500);
  });

  const isHiddenOverlay = (el: Element) =>
    el === overlay &&
    (overlay.style.getPropertyValue('clip-path') !== '' ||
      overlay.style.getPropertyValue('pointer-events') === 'none');

  Object.assign(document, {
    elementsFromPoint: (x: number, y: number) =>
      layout
        .filter(
          ([el, r]) =>
            x >= r.left && x < r.right && y >= r.top && y < r.bottom && !isHiddenOverlay(el),
        )
        .map(([el]) => el),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('isPageTarget', () => {
  it('accepts Document and valid page target descriptors', () => {
    expect(isPageTarget(document)).toBe(true);
    expect(isPageTarget({ kind: 'page' })).toBe(true);
    expect(isPageTarget({ kind: 'page', engine: 'display-media' })).toBe(true);
    expect(isPageTarget({ kind: 'page', engine: 'snapdom', document, live: true })).toBe(true);
  });

  it('rejects non-page values and invalid fields', () => {
    expect(isPageTarget(null)).toBe(false);
    expect(isPageTarget(undefined)).toBe(false);
    expect(isPageTarget(document.createElement('img'))).toBe(false);
    expect(isPageTarget({ kind: 'other' })).toBe(false);
    expect(isPageTarget({ kind: 'page', engine: 'unknown' })).toBe(false);
    expect(isPageTarget({ kind: 'page', live: 'yes' })).toBe(false);
    expect(isPageTarget({ kind: 'page', document: {} })).toBe(false);
  });
});

describe('page-screenshot-display-media', () => {
  it('matches catalog metadata and filters page targets by engine', () => {
    expect(pageScreenshotDisplayMediaMeta).toMatchObject({
      id: 'page-screenshot-display-media',
      kind: 'capture',
      supports: ['sdk'],
      capabilities: ['read:clean-image', 'read:dom'],
      defaultEnabled: true,
      status: 'ready',
    });

    const plugin = createDisplayMediaCapture();
    expect(plugin.canCapture(document)).toBe(true);
    expect(plugin.canCapture({ kind: 'page' })).toBe(true);
    expect(plugin.canCapture({ kind: 'page', engine: 'display-media' })).toBe(true);
    expect(plugin.canCapture({ kind: 'page', engine: 'snapdom' })).toBe(false);
    expect(plugin.canCapture(document.createElement('img'))).toBe(false);
  });

  it('captures viewport PNG, populates privacy masks, hides/restores overlay, and resolves pin/arrow DOM', async () => {
    stubVideoPlayback(1000, 500);
    const { stream, stop } = makeFakeStream({ width: 1000, height: 500 });
    let overlayOpacityDuringCapture = '';
    const getDisplayMedia = vi.fn(async () => stream);
    const hideOverlay = vi.fn(() => {
      overlay.style.setProperty('opacity', '0', 'important');
      overlayOpacityDuringCapture = overlay.style.getPropertyValue('opacity');
      return () => {
        overlay.style.removeProperty('opacity');
      };
    });

    const capturePlugin = createDisplayMediaCapture({ getDisplayMedia, hideOverlay });
    const domPlugin = createDomHybridEnricher();
    const host = await hostWith([capturePlugin, domPlugin]);

    const result = await host.capture({ kind: 'page', engine: 'display-media' });

    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(hideOverlay).toHaveBeenCalledTimes(1);
    expect(overlayOpacityDuringCapture).toBe('0');
    expect(overlay.style.getPropertyValue('opacity')).toBe('');
    expect(stop).toHaveBeenCalledTimes(1);

    expect(result.frame.surface).toMatchObject({
      kind: 'viewport',
      pageTitle: 'Checkout Page',
      geometry: { bitmapW: 1000, bitmapH: 500, cssRect: { x: 0, y: 0, w: 1000, h: 500 } },
    });
    expect(result.frame.asset).toMatchObject({
      kind: 'blob',
      mime: 'image/png',
      source: 'browser-screenshot',
    });
    // Sensitive password field at (200, 200, 200, 50) in 1000x500 -> (20%, 40%, 20%, 10%)
    expect(result.frame.redactionMasks).toContainEqual({ x: 20, y: 40, w: 20, h: 10 });
    expect(result.frame.uninspectableRects).toEqual([]);

    // Wire pin and arrow enrichment through PluginHost -> dom-hybrid-enricher -> resolveDomAt
    let session = createSession({ scopeKey: 'page', frame: result.frame });
    session = addItem(session, {
      shape: { kind: 'pin', pointPct: { x: 15, y: 25 } },
      comment: 'Fix start button',
    });
    session = addItem(session, {
      shape: { kind: 'arrow', fromPct: { x: 15, y: 25 }, toPct: { x: 75, y: 65 } },
      comment: 'Move start to target',
    });

    for (const item of session.items) {
      await host.enrichItem({
        itemId: item.id,
        getSession: () => session,
        commit: (next) => {
          session = next;
        },
      });
    }

    expect(session.items[0]?.enrichment.dom).toMatchObject({
      status: 'matched',
      matches: [{ tagName: 'button', cssSelector: '#start', confidence: 'high' }],
    });
    expect(session.items[1]?.enrichment.dom).toMatchObject({
      status: 'matched',
      matches: [{ tagName: 'button', cssSelector: '#start', confidence: 'high' }],
    });
    expect(session.items[1]?.enrichment.toDom).toMatchObject({
      status: 'matched',
      matches: [{ tagName: 'button', cssSelector: '#target', confidence: 'high' }],
    });
    expect(overlay.style.getPropertyValue('clip-path')).toBe('');

    // Direct call with ArrowShape also resolves fromPct cleanly.
    const directArrow = await result.runtimeCapabilities?.resolveDomAt?.(
      { kind: 'arrow', fromPct: { x: 15, y: 25 }, toPct: { x: 75, y: 65 } },
      never,
    );
    expect(directArrow).toMatchObject({
      status: 'matched',
      matches: [{ cssSelector: '#start' }],
    });
  });

  it('uses built-in overlay hiding when ports.hideOverlay is omitted', async () => {
    stubVideoPlayback(1000, 500);
    const { stream } = makeFakeStream({ width: 1000, height: 500 });
    overlay.style.opacity = '0.8';
    const capturePlugin = createDisplayMediaCapture({
      getDisplayMedia: async () => stream,
    });
    const host = await hostWith([capturePlugin]);

    await host.capture(document);
    expect(overlay.style.opacity).toBe('0.8');
    expect(overlay.style.getPropertyValue('pointer-events')).toBe('');
  });

  it('rejects wrong-tab captures and aborted signals', async () => {
    stubVideoPlayback(1000, 500);
    const { stream, stop } = makeFakeStream({ handle: 'another-tab-handle' });
    const capturePlugin = createDisplayMediaCapture({
      getDisplayMedia: async () => stream,
    });
    const host = await hostWith([capturePlugin]);

    await expect(host.capture({ kind: 'page' })).rejects.toMatchObject({
      code: 'CAPTURE',
      pluginId: 'page-screenshot-display-media',
    });
    expect(stop).toHaveBeenCalledTimes(1);

    const aborted = new AbortController();
    aborted.abort(new Error('cancelled'));
    await expect(host.capture({ kind: 'page' }, { signal: aborted.signal })).rejects.toMatchObject({
      code: 'CAPTURE',
    });
  });
});
