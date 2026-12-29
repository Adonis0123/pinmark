// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installLayout, render, setWindow } from '../../test/dom-fixture.js';
import { captureSnapdomViewport } from './snapdom.js';
import type { SnapdomFn } from './snapdom.js';

type FillMode = 'varied' | 'transparent' | 'uniform-white' | 'varied-with-transparent-rect';

class FakeSnapshotCanvas {
  readonly pixels: Uint8ClampedArray;
  readonly drawCalls: string[] = [];
  readonly textCalls: string[] = [];
  readonly drawImageArgs: number[][] = [];

  constructor(
    readonly width: number,
    readonly height: number,
    mode: FillMode = 'transparent',
    transparentRect?: { x: number; y: number; w: number; h: number },
  ) {
    this.pixels = new Uint8ClampedArray(width * height * 4);
    if (mode === 'uniform-white') {
      this.pixels.fill(255);
    } else if (mode === 'varied' || mode === 'varied-with-transparent-rect') {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          const inGap =
            mode === 'varied-with-transparent-rect' &&
            transparentRect &&
            x >= transparentRect.x &&
            x < transparentRect.x + transparentRect.w &&
            y >= transparentRect.y &&
            y < transparentRect.y + transparentRect.h;
          if (inGap) {
            this.pixels[i] = 0;
            this.pixels[i + 1] = 0;
            this.pixels[i + 2] = 0;
            this.pixels[i + 3] = 0;
          } else {
            this.pixels[i] = (x * 7) % 256;
            this.pixels[i + 1] = (y * 11) % 256;
            this.pixels[i + 2] = 180;
            this.pixels[i + 3] = 255;
          }
        }
      }
    }
  }

  getContext() {
    const { width, height, pixels, drawCalls, textCalls, drawImageArgs } = this;
    const api = {
      drawImage: (
        source: FakeSnapshotCanvas | { width: number; height: number; pixels?: Uint8ClampedArray },
        sx = 0,
        sy = 0,
        sw = source.width,
        sh = source.height,
        dx = 0,
        dy = 0,
        dw = width,
        dh = height,
      ) => {
        drawImageArgs.push([sx, sy, sw, sh, dx, dy, dw, dh]);
        drawCalls.push('drawImage');
        const srcPixels = 'pixels' in source ? source.pixels : undefined;
        if (!srcPixels) return;
        for (let y = 0; y < dh && dy + y < height; y++) {
          for (let x = 0; x < dw && dx + x < width; x++) {
            const srcX = Math.min(source.width - 1, Math.floor(sx + (x / dw) * sw));
            const srcY = Math.min(source.height - 1, Math.floor(sy + (y / dh) * sh));
            const srcIdx = (srcY * source.width + srcX) * 4;
            const dstIdx = ((dy + y) * width + (dx + x)) * 4;
            pixels[dstIdx] = srcPixels[srcIdx] ?? 0;
            pixels[dstIdx + 1] = srcPixels[srcIdx + 1] ?? 0;
            pixels[dstIdx + 2] = srcPixels[srcIdx + 2] ?? 0;
            pixels[dstIdx + 3] = srcPixels[srcIdx + 3] ?? 0;
          }
        }
      },
      getImageData: () => ({ data: pixels.slice() }),
      measureText: (text: string) => ({ width: text.length * 7 }),
      fillText: (text: string) => {
        textCalls.push(text);
        drawCalls.push(`fillText:${text}`);
      },
      stroke: () => drawCalls.push('stroke'),
      fillRect: () => drawCalls.push('fillRect'),
      strokeRect: () => drawCalls.push('strokeRect'),
      clip: () => drawCalls.push('clip'),
      save: () => drawCalls.push('save'),
      restore: () => drawCalls.push('restore'),
      beginPath: () => drawCalls.push('beginPath'),
      rect: () => drawCalls.push('rect'),
      moveTo: () => drawCalls.push('moveTo'),
      lineTo: () => drawCalls.push('lineTo'),
      fill: () => drawCalls.push('fill'),
    };
    return new Proxy(api, {
      get: (target, key) => Reflect.get(target, key),
      set: () => true,
    });
  }

  async convertToBlob({ type }: { type: string }) {
    return new Blob([new Uint8Array([selfWidth(this), selfHeight(this)])], { type });
  }
}

const selfWidth = (c: FakeSnapshotCanvas) => c.width & 0xff;
const selfHeight = (c: FakeSnapshotCanvas) => c.height & 0xff;

let outputCanvases: FakeSnapshotCanvas[] = [];

class TrackedOffscreenCanvas extends FakeSnapshotCanvas {
  constructor(width: number, height: number) {
    super(width, height, 'transparent');
    outputCanvases.push(this);
  }
}

beforeEach(() => {
  outputCanvases = [];
  installLayout();
  render('<main data-rect="0,0,1000,500"><button data-rect="20,20,120,40">Go</button></main>');
  setWindow({ devicePixelRatio: 1 });
  vi.stubGlobal('OffscreenCanvas', TrackedOffscreenCanvas);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('captureSnapdomViewport', () => {
  it('invokes injected snapdom across toCanvas, toBlob, toPng, direct canvas, and Blob outputs', async () => {
    const varied = new FakeSnapshotCanvas(100, 50, 'varied');
    const close = vi.fn();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 100, height: 50, pixels: varied.pixels, close })),
    );

    const adapters: SnapdomFn[] = [
      async () => ({ toCanvas: async () => varied as unknown as HTMLCanvasElement }),
      async () => ({ toBlob: async () => new Blob(['png'], { type: 'image/png' }) }),
      async () => ({ toPng: async () => new Blob(['png'], { type: 'image/png' }) }),
      async () => varied as unknown as HTMLCanvasElement,
      async () => new Blob(['png'], { type: 'image/png' }),
    ];

    for (const snapdom of adapters) {
      const out = await captureSnapdomViewport({ document, snapdom });
      expect(out.blob.type).toBe('image/png');
      expect(out.surface.kind).toBe('viewport');
      expect(out.surface.geometry).toMatchObject({ bitmapW: 100, bitmapH: 50 });
      expect(out.warnings).toEqual([]);
    }
    expect(close).toHaveBeenCalledTimes(3);
  });

  it('crops full-document snapshots to the scrolled viewport', async () => {
    setWindow({ innerWidth: 200, innerHeight: 100, scrollX: 0, scrollY: 50, devicePixelRatio: 1 });
    document.documentElement.setAttribute('data-rect', '0,0,200,100');
    Object.defineProperty(document.documentElement, 'scrollWidth', { value: 200, configurable: true });
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: 300, configurable: true });

    const fullDoc = new FakeSnapshotCanvas(200, 300, 'varied');
    const out = await captureSnapdomViewport({
      document,
      snapdom: async () => fullDoc as unknown as HTMLCanvasElement,
    });

    expect(out.surface.geometry).toEqual({
      bitmapW: 200,
      bitmapH: 100,
      cssRect: { x: 0, y: 0, w: 200, h: 100 },
    });
    expect(outputCanvases[0]!.drawImageArgs[0]).toEqual([0, 50, 200, 100, 0, 0, 200, 100]);
  });

  it('rejects 100% transparent or uniform blank canvases via 8x8 pixel gate and restores overlay', async () => {
    const restore = vi.fn();
    const transparent = new FakeSnapshotCanvas(100, 50, 'transparent');
    await expect(
      captureSnapdomViewport({
        document,
        hideOverlay: () => restore,
        snapdom: async () => transparent as unknown as HTMLCanvasElement,
      }),
    ).rejects.toMatchObject({
      code: 'SNAPSHOT_BLANK',
      canRetry: true,
      wordings: {
        en: 'Page snapshot rendered blank; try browser capture',
        zh: '页面重绘为空白，请改用浏览器截屏',
      },
    });
    expect(restore).toHaveBeenCalledOnce();

    const uniform = new FakeSnapshotCanvas(100, 50, 'uniform-white');
    await expect(
      captureSnapdomViewport({
        document,
        snapdom: async () => uniform as unknown as HTMLCanvasElement,
      }),
    ).rejects.toMatchObject({ code: 'SNAPSHOT_BLANK' });
  });

  it('detects and hatches video, cross-origin iframe, and webgl canvas without calling getContext on host canvases', async () => {
    render(`
      <video data-rect="10,10,120,80"></video>
      <iframe id="xorigin" data-rect="150,10,120,80"></iframe>
      <iframe id="sameorigin" data-rect="150,110,120,80"></iframe>
      <canvas id="three" data-engine="three.js r170" data-rect="300,10,120,80"></canvas>
      <canvas id="unpreserved-gl" data-rect="450,10,100,80"></canvas>
      <canvas id="plain-2d" data-rect="600,10,100,80"></canvas>
    `);

    const xoriginFrame = document.querySelector<HTMLIFrameElement>('#xorigin')!;
    Object.defineProperty(xoriginFrame, 'contentDocument', {
      get() {
        throw new DOMException('Blocked cross-origin frame', 'SecurityError');
      },
      configurable: true,
    });
    const sameOriginFrame = document.querySelector<HTMLIFrameElement>('#sameorigin')!;
    Object.defineProperty(sameOriginFrame, 'contentDocument', {
      value: document.implementation.createHTMLDocument(),
      configurable: true,
    });

    const spyProtoGetContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    const threeCanvas = document.querySelector<HTMLCanvasElement>('#three')!;
    const unpreservedCanvas = document.querySelector<HTMLCanvasElement>('#unpreserved-gl')!;
    const plain2dCanvas = document.querySelector<HTMLCanvasElement>('#plain-2d')!;
    const spyThree = vi.spyOn(threeCanvas, 'getContext');
    const spyUnpreserved = vi.spyOn(unpreservedCanvas, 'getContext');
    const spyPlain = vi.spyOn(plain2dCanvas, 'getContext');

    // Make #unpreserved-gl region transparent in the snapshot output while #plain-2d has pixels.
    const rendered = new FakeSnapshotCanvas(1000, 500, 'varied-with-transparent-rect', {
      x: 450,
      y: 10,
      w: 100,
      h: 80,
    });

    await captureSnapdomViewport({
      document,
      snapdom: async () => rendered as unknown as HTMLCanvasElement,
    });

    // Zero calls to host canvas getContext -> never allocates WebGL or locks 2D contexts.
    expect(spyProtoGetContext).not.toHaveBeenCalled();
    expect(spyThree).not.toHaveBeenCalled();
    expect(spyUnpreserved).not.toHaveBeenCalled();
    expect(spyPlain).not.toHaveBeenCalled();

    const outCanvas = outputCanvases[0]!;
    expect(outCanvas.textCalls).toEqual(['video', 'iframe', 'webgl', 'webgl']);
    expect(outCanvas.drawCalls.filter((c) => c === 'stroke')).toHaveLength(4);
  });

  it('records a drift warning when DOM scroll/layout changes during snapdom capture', async () => {
    const varied = new FakeSnapshotCanvas(1000, 500, 'varied');
    const out = await captureSnapdomViewport({
      document,
      snapdom: async () => {
        setWindow({ scrollY: 80 });
        return varied as unknown as HTMLCanvasElement;
      },
    });
    expect(out.snapshot.stale).toBe(true);
    expect(out.warnings).toHaveLength(1);
    expect(out.warnings[0]).toMatch(/stale/i);
  });

  it('revokes object URLs in decodeBlob img fallback on both resolve and reject paths', async () => {
    vi.stubGlobal('createImageBitmap', undefined);
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:snapdom-test');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    // 1. Reject path: img.decode() fails -> object URL is still revoked.
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreate(tagName);
      if (tagName.toLowerCase() === 'img') {
        Object.defineProperty(el, 'decode', {
          value: vi.fn(async () => {
            throw new Error('corrupt-png');
          }),
          configurable: true,
        });
      }
      return el;
    }) as typeof document.createElement);

    await expect(
      captureSnapdomViewport({
        document,
        snapdom: async () => new Blob(['bad'], { type: 'image/png' }),
      }),
    ).rejects.toThrow('corrupt-png');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:snapdom-test');

    // 2. Resolve path: img.decode() succeeds -> object URL is revoked in finally.
    const varied = new FakeSnapshotCanvas(100, 50, 'varied');
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreate(tagName);
      if (tagName.toLowerCase() === 'img') {
        Object.defineProperty(el, 'width', { value: 100, configurable: true });
        Object.defineProperty(el, 'height', { value: 50, configurable: true });
        Object.defineProperty(el, 'naturalWidth', { value: 100, configurable: true });
        Object.defineProperty(el, 'naturalHeight', { value: 50, configurable: true });
        Object.defineProperty(el, 'pixels', { value: varied.pixels, configurable: true });
        Object.defineProperty(el, 'decode', {
          value: vi.fn(async () => undefined),
          configurable: true,
        });
      }
      return el;
    }) as typeof document.createElement);

    const out = await captureSnapdomViewport({
      document,
      snapdom: async () => new Blob(['ok'], { type: 'image/png' }),
    });
    expect(out.surface.geometry).toMatchObject({ bitmapW: 100, bitmapH: 50 });
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenLastCalledWith('blob:snapdom-test');
  });
});
