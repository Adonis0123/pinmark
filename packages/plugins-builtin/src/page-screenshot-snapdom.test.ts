// @vitest-environment happy-dom
import type { SnapdomFn } from '@ua/browser';
import { addItem, createSession, readImageMime } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hostWith, never } from '../test/helpers.js';
import {
  createDomHybridEnricher,
  createPlugins,
  createSnapdomCapture,
  pageScreenshotSnapdomMeta,
} from './index.js';

class FakeSnapshotCanvas {
  readonly pixels: Uint8ClampedArray;

  constructor(
    readonly width: number,
    readonly height: number,
    varied = false,
  ) {
    this.pixels = new Uint8ClampedArray(width * height * 4);
    if (varied) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          this.pixels[i] = (x * 13) % 256;
          this.pixels[i + 1] = (y * 17) % 256;
          this.pixels[i + 2] = 200;
          this.pixels[i + 3] = 255;
        }
      }
    }
  }

  getContext() {
    const { width, height, pixels } = this;
    return {
      drawImage: (
        source: FakeSnapshotCanvas,
        sx = 0,
        sy = 0,
        sw = source.width,
        sh = source.height,
        dx = 0,
        dy = 0,
        dw = width,
        dh = height,
      ) => {
        for (let y = 0; y < dh && dy + y < height; y++) {
          for (let x = 0; x < dw && dx + x < width; x++) {
            const srcX = Math.min(source.width - 1, Math.floor(sx + (x / dw) * sw));
            const srcY = Math.min(source.height - 1, Math.floor(sy + (y / dh) * sh));
            const s = (srcY * source.width + srcX) * 4;
            const d = ((dy + y) * width + (dx + x)) * 4;
            pixels[d] = source.pixels[s] ?? 0;
            pixels[d + 1] = source.pixels[s + 1] ?? 0;
            pixels[d + 2] = source.pixels[s + 2] ?? 0;
            pixels[d + 3] = source.pixels[s + 3] ?? 0;
          }
        }
      },
      getImageData: () => ({ data: pixels.slice() }),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      measureText: (t: string) => ({ width: t.length * 7 }),
      fillText: vi.fn(),
    };
  }

  async convertToBlob({ type }: { type: string }) {
    return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42, 43])], { type });
  }
}

let layout: Array<[Element, DOMRect]>;
let overlay: HTMLElement;

beforeEach(() => {
  vi.stubGlobal('OffscreenCanvas', FakeSnapshotCanvas);
  Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 400, configurable: true });
  Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
  Object.defineProperty(document.documentElement, 'clientWidth', { value: 800, configurable: true });
  Object.defineProperty(document.documentElement, 'clientHeight', { value: 400, configurable: true });

  document.title = 'Snapdom Demo';
  document.body.innerHTML =
    '<button id="cta">Deploy</button>' +
    '<input id="pw" type="password" value="s3cr3t" />' +
    '<pinmark-annotator></pinmark-annotator>';

  const cta = document.querySelector('#cta')!;
  const pw = document.querySelector('#pw')!;
  overlay = document.querySelector('pinmark-annotator')!;
  const full = new DOMRect(0, 0, 800, 400);
  layout = [
    [overlay, full],
    [cta, new DOMRect(80, 40, 160, 40)],
    [pw, new DOMRect(400, 200, 200, 40)],
    [document.body, full],
    [document.documentElement, full],
  ];

  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return layout.find(([el]) => el === this)?.[1] ?? new DOMRect(0, 0, 800, 400);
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

const readySnapdom = (): SnapdomFn =>
  vi.fn(async () => ({
    toCanvas: async () => new FakeSnapshotCanvas(800, 400, true) as unknown as HTMLCanvasElement,
  }));

describe('page-screenshot-snapdom', () => {
  it('matches catalog metadata and filters page targets by engine', () => {
    expect(pageScreenshotSnapdomMeta).toMatchObject({
      id: 'page-screenshot-snapdom',
      kind: 'capture',
      supports: ['sdk'],
      capabilities: ['read:dom', 'read:clean-image'],
      defaultEnabled: false,
      status: 'ready',
    });

    const plugin = createSnapdomCapture({ snapdom: readySnapdom() });
    expect(plugin.canCapture(document)).toBe(true);
    expect(plugin.canCapture({ kind: 'page' })).toBe(true);
    expect(plugin.canCapture({ kind: 'page', engine: 'snapdom' })).toBe(true);
    expect(plugin.canCapture({ kind: 'page', engine: 'snapdom', live: true })).toBe(true);
    expect(plugin.canCapture({ kind: 'page', engine: 'display-media' })).toBe(false);
    expect(plugin.canCapture(document.createElement('img'))).toBe(false);
  });

  it('captures viewport PNG with injected snapdom and wires resolveDomAt', async () => {
    const snapdom = readySnapdom();
    const plugin = createSnapdomCapture({ snapdom });
    const host = await hostWith([plugin, createDomHybridEnricher()]);

    const result = await host.capture({ kind: 'page', engine: 'snapdom' });

    expect(snapdom).toHaveBeenCalledTimes(1);
    expect(result.pendingFrame).toBeUndefined();
    expect(result.frame.surface).toMatchObject({
      kind: 'viewport',
      pageTitle: 'Snapdom Demo',
      geometry: { bitmapW: 800, bitmapH: 400, cssRect: { x: 0, y: 0, w: 800, h: 400 } },
    });
    expect(result.frame.asset).toMatchObject({
      kind: 'blob',
      mime: 'image/png',
      source: 'browser-screenshot',
    });
    // Password field at (400, 200, 200, 40) in 800x400 -> (50%, 50%, 25%, 10%)
    expect(result.frame.redactionMasks).toContainEqual({ x: 50, y: 50, w: 25, h: 10 });
    expect(result.frame.uninspectableRects).toEqual([]);

    let session = addItem(createSession({ scopeKey: 'snap', frame: result.frame }), {
      shape: { kind: 'pin', pointPct: { x: 20, y: 15 } },
      comment: 'Check deploy button',
    });
    await host.enrichItem({
      itemId: session.items[0]!.id,
      getSession: () => session,
      commit: (next) => {
        session = next;
      },
    });
    expect(session.items[0]?.enrichment.dom).toMatchObject({
      status: 'matched',
      matches: [{ tagName: 'button', cssSelector: '#cta', confidence: 'high' }],
    });
  });

  it('returns an immediate placeholder frame + pendingFrame in live mode with live resolveDomAt', async () => {
    let releaseSnapdom!: (value: { toCanvas: () => Promise<HTMLCanvasElement> }) => void;
    const snapdom: SnapdomFn = vi.fn(
      () =>
        new Promise((resolve) => {
          releaseSnapdom = resolve;
        }),
    );

    const plugin = createSnapdomCapture({ snapdom });
    const host = await hostWith([plugin, createDomHybridEnricher()]);

    // Must resolve immediately before `releaseSnapdom` is called!
    const initial = await host.capture({ kind: 'page', engine: 'snapdom', live: true });

    expect(initial.pendingFrame).toBeInstanceOf(Promise);
    expect(initial.frame.asset.kind).toBe('blob');
    if (initial.frame.asset.kind === 'blob') {
      expect(await readImageMime(initial.frame.asset.blob)).toBe('image/png');
    }
    expect(initial.frame.redactionMasks).toContainEqual({ x: 50, y: 50, w: 25, h: 10 });

    // Live DOM lookup works immediately while background capture is still pending.
    const liveMatch = await initial.runtimeCapabilities?.resolveDomAt?.(
      { kind: 'pin', pointPct: { x: 20, y: 15 } },
      never,
    );
    expect(liveMatch).toMatchObject({
      status: 'matched',
      matches: [{ tagName: 'button', cssSelector: '#cta', confidence: 'high' }],
    });

    // Resolve background HD capture and verify frame upgrade keeps the same frame id.
    releaseSnapdom({
      toCanvas: async () => new FakeSnapshotCanvas(800, 400, true) as unknown as HTMLCanvasElement,
    });
    const upgraded = await initial.pendingFrame!;

    expect(upgraded.frame.id).toBe(initial.frame.id);
    expect(upgraded.frame.asset.kind).toBe('blob');
    if (upgraded.frame.asset.kind === 'blob' && initial.frame.asset.kind === 'blob') {
      expect(upgraded.frame.asset.blob).not.toBe(initial.frame.asset.blob);
      expect(await readImageMime(upgraded.frame.asset.blob)).toBe('image/png');
    }
    const upgradedMatch = await upgraded.runtimeCapabilities?.resolveDomAt?.(
      { kind: 'pin', pointPct: { x: 20, y: 15 } },
      never,
    );
    expect(upgradedMatch).toMatchObject({
      status: 'matched',
      matches: [{ cssSelector: '#cta' }],
    });
  });

  it('reports missing-port without ports.snapdom and takes precedence over display-media when enabled', async () => {
    const missing = createPlugins('sdk', {}, { 'page-screenshot-snapdom': { enabled: true } });
    expect(missing.skipped).toContainEqual({
      id: 'page-screenshot-snapdom',
      reason: 'missing-port',
    });

    const snapdom = readySnapdom();
    const getDisplayMedia = vi.fn();
    const { plugins, skipped } = createPlugins(
      'sdk',
      { snapdom, getDisplayMedia },
      { 'page-screenshot-snapdom': { enabled: true } },
    );
    expect(skipped).toEqual([]);

    const host = await hostWith(plugins);
    const captured = await host.capture({ kind: 'page' });
    expect(captured.frame.surface.kind).toBe('viewport');
    expect(snapdom).toHaveBeenCalledTimes(1);
    expect(getDisplayMedia).not.toHaveBeenCalled();
  });
});
