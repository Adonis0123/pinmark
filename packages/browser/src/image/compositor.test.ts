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

  it.each(calls)('%s rejects when the asset is only a link', async (_name, call) => {
    const link: ImageAsset = { kind: 'url', url: 'https://cdn.test/a.png', reason: 'cors' };
    const error = await call(createImageCompositor(), link).catch((e: unknown) => e);
    expect(isImageUnreadableError(error)).toBe(true);
    expect((error as ImageUnreadableError).reason).toBe('cors');
  });

  it.each(calls)('%s rejects when the image cannot be decoded', async (_name, call) => {
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('bad data')));
    await expect(call(createImageCompositor(), asset)).rejects.toMatchObject({ reason: 'decode' });
  });

  it.each(calls)('%s stops when aborted', async (_name, call) => {
    const controller = new AbortController();
    const pending = call(createImageCompositor(), asset, controller.signal);
    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow('cancelled');
    expect(close).toHaveBeenCalledOnce();
  });

  it('rejects invalid masks', async () => {
    const masks = [{ x: 60, y: 0, w: 50, h: 10 }];
    const pending = createImageCompositor().redact({ asset, masks, signal });
    await expect(pending).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});
