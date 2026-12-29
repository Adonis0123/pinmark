import { ValidationError } from '@ua/core';
import { describe, expect, it } from 'vitest';
import { blackoutPixels, cropPixelRect } from './pixels.js';

const size = { width: 10, height: 10 };

/** Every byte differs from black and from its neighbours, with varying alpha. */
function noise({ width, height } = size) {
  return Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => 1 + ((i * 37) % 250));
}

function blacked(pixels: Uint8ClampedArray, before: Uint8ClampedArray, width = size.width) {
  const result: string[] = [];
  for (let i = 0; i < pixels.length; i += 4) {
    const now = [...pixels.slice(i, i + 4)];
    if (now.join() === '0,0,0,255') result.push(`${(i / 4) % width},${Math.floor(i / 4 / width)}`);
    else expect(now).toEqual([...before.slice(i, i + 4)]);
  }
  return result;
}

function run(masks: Array<{ x: number; y: number; w: number; h: number }>) {
  const before = noise();
  const pixels = before.slice();
  blackoutPixels(pixels, size, masks);
  return blacked(pixels, before);
}

describe('blackoutPixels', () => {
  it('blacks out masked pixels and rounds fractional masks outward', () => {
    expect(run([{ x: 20, y: 30, w: 20, h: 10 }])).toEqual(['2,3', '3,3']);
    expect(run([{ x: 25, y: 35, w: 10, h: 1 }])).toEqual(['2,3', '3,3']);
  });

  it('handles edge, overlapping, and full masks', () => {
    const cells = run([
      { x: 90, y: 90, w: 10, h: 10 },
      { x: 80, y: 90, w: 20, h: 10 },
      { x: 0, y: 0, w: 10, h: 10 },
    ]);
    expect(cells).toEqual(['0,0', '8,9', '9,9']);
    expect(run([{ x: 0, y: 0, w: 100, h: 100 }])).toHaveLength(100);
  });

  it('changes nothing with empty or zero-area masks', () => {
    const noOps: Array<[string, Array<{ x: number; y: number; w: number; h: number }>]> = [
      ['no masks', []],
      ['zero width on a pixel edge', [{ x: 20, y: 20, w: 0, h: 50 }]],
      ['zero width inside a pixel', [{ x: 25, y: 20, w: 0, h: 50 }]],
      ['zero height inside a pixel', [{ x: 20, y: 25, w: 50, h: 0 }]],
    ];
    for (const [label, masks] of noOps) {
      expect(run(masks), label).toEqual([]);
    }
  });

  it('rejects invalid masks before touching any pixel and rejects wrong-size buffers', () => {
    const badMasks = [
      { x: 60, y: 0, w: 50, h: 10 },
      { x: 101, y: 0, w: 0, h: 10 },
      { x: -1, y: 0, w: 5, h: 5 },
      { x: Number.NaN, y: 0, w: 5, h: 5 },
    ];
    for (const bad of badMasks) {
      const before = noise();
      const pixels = before.slice();
      const masks = [{ x: 0, y: 0, w: 50, h: 50 }, bad];
      expect(() => blackoutPixels(pixels, size, masks), JSON.stringify(bad)).toThrow(ValidationError);
      expect(pixels, JSON.stringify(bad)).toEqual(before);
    }
    expect(() => blackoutPixels(new Uint8ClampedArray(4), size, [])).toThrow(/does not match/);
  });
});

describe('cropPixelRect', () => {
  it('rounds half pixels outward and preserves whole pixels despite float noise', () => {
    expect(cropPixelRect({ x: 25, y: 25, w: 20, h: 20 }, size)).toEqual({ x: 2, y: 2, w: 3, h: 3 });
    const rect = cropPixelRect({ x: 33.3, y: 0, w: 33.3, h: 100 }, { width: 1000, height: 10 });
    expect(rect).toEqual({ x: 333, y: 0, w: 333, h: 10 });
  });

  it('grows by padding up to bitmap edges and rejects empty regions without padding', () => {
    const region = { x: 10, y: 50, w: 20, h: 20 };
    expect(cropPixelRect(region, size, 2)).toEqual({ x: 0, y: 3, w: 5, h: 6 });
    expect(cropPixelRect(region, size, 1000)).toEqual({ x: 0, y: 0, w: 10, h: 10 });
    expect(cropPixelRect(region, size, 0.2)).toEqual({ x: 0, y: 4, w: 4, h: 4 });

    const line = { x: 50, y: 50, w: 0, h: 0 };
    expect(() => cropPixelRect(line, size)).toThrow(/empty/);
    expect(cropPixelRect(line, size, 1)).toEqual({ x: 4, y: 4, w: 2, h: 2 });
  });

  it('rejects invalid padding values', () => {
    for (const padding of [-1, Number.NaN, Infinity]) {
      expect(() => cropPixelRect({ x: 0, y: 0, w: 10, h: 10 }, size, padding), String(padding)).toThrow(
        /padding/,
      );
    }
  });
});
