import type { ImageAsset, ImageCompositor } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createImageCompositor } from './compositor.js';
import type { ImageUnreadableError } from './errors.js';
import { isImageUnreadableError } from './errors.js';

/** Just enough canvas to follow pixels: a PNG is the raw RGBA buffer with its size in front. */
class FakeCanvas {
  readonly pixels: Uint8ClampedArray;
  readonly calls: string[] = [];
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.pixels = new Uint8ClampedArray(width * height * 4);
    canvases.push(this);
  }
  getContext() {
    const { width, height, pixels, calls } = this;
    const draw = {
      drawImage: (source: { width: number; height: number; pixels: Uint8ClampedArray }, dx: number, dy: number) => {
        calls.push('drawImage');
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const at = ((y - dy) * source.width + (x - dx)) * 4;
            pixels.set(source.pixels.slice(at, at + 4), (y * width + x) * 4);
          }
        }
      },
      getImageData: () => ({ data: pixels.slice() }),
      putImageData: (image: { data: Uint8ClampedArray }) => {
        calls.push('putImageData');
        pixels.set(image.data);
      },
      measureText: () => ({ actualBoundingBoxAscent: 1, actualBoundingBoxDescent: 0 }),
      fillText: (text: string) => calls.push(`fillText ${text}`),
    };
    return new Proxy(draw, {
      get: (target, key) => Reflect.get(target, key) ?? (() => calls.push(String(key))),
      set: () => true,
    });
  }
  async convertToBlob({ type }: { type: string }) {
    return new Blob([new Uint8Array([this.width, this.height]), this.pixels.slice()], { type });
  }
}

let canvases: FakeCanvas[] = [];
const close = vi.fn();
const signal = new AbortController().signal;

const asset: ImageAsset = {
  kind: 'blob',
  blob: new Blob(['image'], { type: 'image/jpeg' }),
  mime: 'image/jpeg',
  source: 'original-media',
};
const white = { width: 10, height: 10, pixels: new Uint8ClampedArray(400).fill(255), close };

async function read(blob: Blob) {
  const [width = 0, height = 0, ...pixels] = new Uint8Array(await blob.arrayBuffer());
  const black: string[] = [];
  for (let i = 0; i < width * height; i++) {
    const pixel = pixels.slice(i * 4, i * 4 + 4).join();
    if (pixel === '0,0,0,255') black.push(`${i % width},${Math.floor(i / width)}`);
    else expect(pixel).toBe('255,255,255,255');
  }
  return { width, height, black };
}

beforeEach(() => {
  canvases = [];
  close.mockClear();
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  vi.stubGlobal('createImageBitmap', vi.fn(async () => white));
});
afterEach(() => vi.unstubAllGlobals());

const mask = { x: 20, y: 20, w: 10, h: 10 };
const calls: Array<[string, (c: ImageCompositor, a: ImageAsset, s?: AbortSignal) => Promise<Blob>]> = [
  ['redact', (c, a, s = signal) => c.redact({ asset: a, masks: [mask], signal: s })],
  ['annotate', (c, a, s = signal) => c.annotate({ asset: a, masks: [mask], items: [], signal: s })],
  [
    'crop',
    (c, a, s = signal) =>
      c.crop({ asset: a, masks: [mask], region: { x: 0, y: 0, w: 50, h: 50 }, signal: s }),
  ],
];

describe('createImageCompositor', () => {
  it('returns a redrawn PNG with the masked pixels gone', async () => {
    const blob = await createImageCompositor().redact({ asset, masks: [mask], signal });
    expect(blob.type).toBe('image/png');
    expect(await read(blob)).toEqual({ width: 10, height: 10, black: ['2,2'] });
    expect(close).toHaveBeenCalledOnce();
  });

  it('leaves the pixels alone without masks', async () => {
    const blob = await createImageCompositor().redact({ asset, masks: [], signal });
    expect((await read(blob)).black).toEqual([]);
  });

  it('blacks out before drawing marks', async () => {
    const items = [
      { seq: 7, shape: { kind: 'pin' as const, pointPct: { x: 50, y: 50 } } },
      { seq: 8, shape: { kind: 'box' as const, bboxPct: { x: 0, y: 0, w: 50, h: 50 } } },
    ];
    await createImageCompositor().annotate({ asset, masks: [mask], items, signal });
    const log = canvases[0]!.calls;
    expect(log.slice(0, 2)).toEqual(['drawImage', 'putImageData']);
    expect(log.filter((c) => c.startsWith('fillText'))).toEqual(['fillText 7', 'fillText 8']);
    expect(log.filter((c) => c === 'stroke')).toHaveLength(4);
  });

  it('crops the redacted image, with optional padding', async () => {
    const region = { x: 20, y: 20, w: 20, h: 20 };
    const crop = (cropPadding?: number) =>
      createImageCompositor(cropPadding === undefined ? {} : { cropPadding })
        .crop({ asset, masks: [mask], region, signal })
        .then(read);
    expect(await crop()).toEqual({ width: 2, height: 2, black: ['0,0'] });
    expect(await crop(1)).toEqual({ width: 4, height: 4, black: ['1,1'] });
  });

  it('rejects url-only assets across redact, annotate, and crop', async () => {
    const link: ImageAsset = { kind: 'url', url: 'https://cdn.test/a.png', reason: 'cors' };
    for (const [name, call] of calls) {
      const error = await call(createImageCompositor(), link).catch((e: unknown) => e);
      expect(isImageUnreadableError(error), name).toBe(true);
      expect((error as ImageUnreadableError).reason, name).toBe('cors');
    }
  });

  it('rejects undecodable images across redact, annotate, and crop', async () => {
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('bad data')));
    for (const [name, call] of calls) {
      await expect(call(createImageCompositor(), asset), name).rejects.toMatchObject({
        reason: 'decode',
      });
    }
  });

  it('stops when aborted across redact, annotate, and crop and closes the bitmap', async () => {
    for (const [name, call] of calls) {
      close.mockClear();
      const controller = new AbortController();
      const pending = call(createImageCompositor(), asset, controller.signal);
      controller.abort(new Error('cancelled'));
      await expect(pending, name).rejects.toThrow('cancelled');
      expect(close, name).toHaveBeenCalledOnce();
    }
  });

  it('rejects invalid masks', async () => {
    const masks = [{ x: 60, y: 0, w: 50, h: 10 }];
    const pending = createImageCompositor().redact({ asset, masks, signal });
    await expect(pending).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('draws curved and straight arrows via Path2D with double stroke (halo + accent)', async () => {
    const pathOps: string[] = [];
    class FakePath2D {
      readonly ops: string[] = [];
      moveTo(x: number, y: number) {
        this.ops.push(`M ${x.toFixed(2)},${y.toFixed(2)}`);
        pathOps.push(`M ${x.toFixed(2)},${y.toFixed(2)}`);
      }
      lineTo(x: number, y: number) {
        this.ops.push(`L ${x.toFixed(2)},${y.toFixed(2)}`);
        pathOps.push(`L ${x.toFixed(2)},${y.toFixed(2)}`);
      }
      quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
        this.ops.push(`Q ${cx.toFixed(2)},${cy.toFixed(2)} ${x.toFixed(2)},${y.toFixed(2)}`);
        pathOps.push(`Q ${cx.toFixed(2)},${cy.toFixed(2)} ${x.toFixed(2)},${y.toFixed(2)}`);
      }
    }
    const strokes: Array<{ color: string; width: number; hasPath: boolean }> = [];
    class RecordingCanvas extends FakeCanvas {
      override getContext() {
        const base = super.getContext();
        let strokeStyle = '';
        let lineWidth = 0;
        return new Proxy(base, {
          get: (target, key) => {
            if (key === 'stroke') {
              return (path?: unknown) => {
                strokes.push({
                  color: strokeStyle,
                  width: lineWidth,
                  hasPath: path instanceof FakePath2D,
                });
                this.calls.push(path instanceof FakePath2D ? 'stroke(Path2D)' : 'stroke');
              };
            }
            return Reflect.get(target, key);
          },
          set: (target, key, value) => {
            if (key === 'strokeStyle') strokeStyle = String(value);
            if (key === 'lineWidth') lineWidth = Number(value);
            return Reflect.set(target, key, value);
          },
        });
      }
    }

    vi.stubGlobal('Path2D', FakePath2D);
    vi.stubGlobal('OffscreenCanvas', RecordingCanvas);
    const large = { width: 200, height: 100, pixels: new Uint8ClampedArray(200 * 100 * 4).fill(255), close };
    vi.stubGlobal('createImageBitmap', vi.fn(async () => large));

    await createImageCompositor().annotate({
      asset,
      masks: [],
      items: [
        {
          seq: 1,
          shape: { kind: 'arrow', fromPct: { x: 10, y: 50 }, toPct: { x: 90, y: 50 }, bend: 20 },
        },
        {
          seq: 2,
          shape: { kind: 'arrow', fromPct: { x: 50, y: 50 }, toPct: { x: 50, y: 50 } },
        },
      ],
      signal,
    });

    // Each arrow is stroked twice with Path2D: white halo wider than blue accent.
    expect(strokes).toHaveLength(4);
    expect(strokes.every((s) => s.hasPath)).toBe(true);
    expect(strokes[0]!.color).toBe('#FFFFFF');
    expect(strokes[1]!.color).toBe('#2563EB');
    expect(strokes[0]!.width).toBeGreaterThan(strokes[1]!.width);
    // Arrow 1 has curved control point (cy !== 50) plus two arrowhead wings (2 lineTo ops).
    expect(pathOps.some((op) => op.startsWith('Q 100.00,114.00 180.00,50.00'))).toBe(true);
    expect(pathOps.filter((op) => op.startsWith('L '))).toHaveLength(2);
    // Numbered badges drawn for both arrows.
    expect(canvases[0]!.calls.filter((c) => c.startsWith('fillText'))).toEqual([
      'fillText 1',
      'fillText 2',
    ]);
  });

  it('falls back cleanly to ctx curve drawing when Path2D is unavailable', async () => {
    vi.stubGlobal('Path2D', undefined);
    await createImageCompositor().annotate({
      asset,
      masks: [],
      items: [
        { seq: 3, shape: { kind: 'arrow', fromPct: { x: 10, y: 10 }, toPct: { x: 90, y: 90 } } },
      ],
      signal,
    });
    const log = canvases[0]!.calls;
    expect(log.filter((c) => c === 'quadraticCurveTo')).toHaveLength(2);
    expect(log.filter((c) => c === 'stroke')).toHaveLength(2);
    expect(log.filter((c) => c.startsWith('fillText'))).toEqual(['fillText 3']);
  });
});
