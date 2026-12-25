import { describe, expect, it } from 'vitest';
import { GeometryError, ValidationError } from './errors.js';
import type { MediaLayout, ObjectFit } from './geometry.js';
import {
  bboxPctFromPoints,
  bboxPctToBitmapRect,
  bboxPctToClientRect,
  bitmapPointToCss,
  clientPointToPct,
  computeRenderedMediaRect,
  computeVisibleMediaRect,
  cssPointToBitmap,
  pctToClientPoint,
} from './geometry.js';

const box = { x: 10, y: 20, w: 200, h: 100 };

describe('computeRenderedMediaRect: object-fit', () => {
  const landscape = { naturalW: 400, naturalH: 100 };
  const portrait = { naturalW: 100, naturalH: 400 };
  const sameRatio = { naturalW: 400, naturalH: 200 };
  const small = { naturalW: 40, naturalH: 20 };

  it.each<[ObjectFit, string, { naturalW: number; naturalH: number }, number[]]>([
    ['fill', 'landscape', landscape, [10, 20, 200, 100]],
    ['fill', 'portrait', portrait, [10, 20, 200, 100]],
    ['fill', 'same ratio', sameRatio, [10, 20, 200, 100]],
    ['contain', 'landscape', landscape, [10, 45, 200, 50]],
    ['contain', 'portrait', portrait, [97.5, 20, 25, 100]],
    ['contain', 'same ratio', sameRatio, [10, 20, 200, 100]],
    ['contain', 'small (scales up)', small, [10, 20, 200, 100]],
    ['cover', 'landscape', landscape, [-90, 20, 400, 100]],
    ['cover', 'portrait', portrait, [10, -330, 200, 800]],
    ['cover', 'same ratio', sameRatio, [10, 20, 200, 100]],
    ['none', 'landscape', landscape, [-90, 20, 400, 100]],
    ['none', 'portrait', portrait, [60, -130, 100, 400]],
    ['none', 'same ratio', sameRatio, [-90, -30, 400, 200]],
    ['scale-down', 'landscape (contain branch)', landscape, [10, 45, 200, 50]],
    ['scale-down', 'portrait (contain branch)', portrait, [97.5, 20, 25, 100]],
    ['scale-down', 'same ratio (contain branch)', sameRatio, [10, 20, 200, 100]],
    ['scale-down', 'small (none branch)', small, [90, 60, 40, 20]],
  ])('%s, %s', (objectFit, _name, natural, [x, y, w, h]) => {
    expect(computeRenderedMediaRect({ contentBox: box, ...natural, objectFit })).toEqual({
      x,
      y,
      w,
      h,
    });
  });

  it('defaults to fill and rejects unknown values', () => {
    expect(computeRenderedMediaRect({ contentBox: box, ...landscape })).toEqual(box);
    expect(() =>
      computeRenderedMediaRect({ contentBox: box, ...landscape, objectFit: 'zoom' as ObjectFit }),
    ).toThrow(/Unsupported object-fit "zoom"/);
  });

  it('keeps float precision', () => {
    const rect = computeRenderedMediaRect({
      contentBox: { x: 0.1, y: 0.2, w: 100.3, h: 50.7 },
      naturalW: 3,
      naturalH: 7,
      objectFit: 'contain',
    });
    expect(rect.w).toBeCloseTo((50.7 * 3) / 7, 10);
    expect(rect.x).toBeCloseTo(0.1 + (100.3 - (50.7 * 3) / 7) / 2, 10);
    expect(rect.h).toBe(50.7);
  });
});

describe('computeRenderedMediaRect: object-position', () => {
  // 40x20 media in the 200x100 box: free space is 160 x 80, box origin is (10, 20).
  const at = (objectPosition: string) => {
    const { x, y } = computeRenderedMediaRect({
      contentBox: box,
      naturalW: 40,
      naturalH: 20,
      objectFit: 'none',
      objectPosition,
    });
    return [x - box.x, y - box.y];
  };

  it.each([
    ['center', 80, 40],
    ['left', 0, 40],
    ['right', 160, 40],
    ['top', 80, 0],
    ['bottom', 80, 80],
    ['25%', 40, 40],
    ['12px', 12, 40],
    ['0', 0, 40],
    ['left top', 0, 0],
    ['top left', 0, 0],
    ['bottom right', 160, 80],
    ['center bottom', 80, 80],
    ['bottom center', 80, 80],
    ['center left', 0, 40],
    ['25% 75%', 40, 60],
    ['10px 20px', 10, 20],
    ['-10px 150%', -10, 120],
    ['left 25%', 0, 20],
    ['10px center', 10, 40],
    ['right 10px bottom 20%', 150, 64],
    ['bottom 20% right 10px', 150, 64],
    ['left 10px top 5px', 10, 5],
    ['calc(100% - 10px) 80%', 150, 64],
    ['calc(-5px + 50%) calc(100% - 1.5px)', 75, 78.5],
    ['  RIGHT   Top ', 160, 0],
    ['1e1px .5px', 10, 0.5],
  ])('%s', (value, x, y) => {
    const [gotX, gotY] = at(value);
    expect(gotX).toBeCloseTo(x, 10);
    expect(gotY).toBeCloseTo(y, 10);
  });

  it.each([
    '',
    'middle',
    '10',
    '1em',
    'inherit',
    'top 10px',
    '10px left',
    'left right',
    'top bottom',
    'left 10px top',
    'left 10px right 10px',
    'center 10px top 5px',
    '1px 2px 3px 4px',
    '1px 2px 3px 4px 5px',
    'calc(100% - 1em) 0',
    'calc(2 * 10px) 0',
    'calc(100% -10px) 0',
    'calc() 0',
    'var(--x) 0',
  ])('throws on unsupported "%s"', (value) => {
    expect(() => at(value)).toThrow(GeometryError);
    expect(() => at(value)).toThrow(/Unsupported object-position/);
  });

  it('applies percentages to negative free space when cropping', () => {
    const layout: MediaLayout = {
      contentBox: box,
      naturalW: 400,
      naturalH: 100,
      objectFit: 'cover',
    };
    expect(computeRenderedMediaRect({ ...layout, objectPosition: 'left' }).x).toBe(10);
    expect(computeRenderedMediaRect({ ...layout, objectPosition: 'right' }).x).toBe(-190);
  });
});

describe('computeRenderedMediaRect: invalid sizes', () => {
  const bad = [0, -1, NaN, Infinity, -Infinity];
  it.each(bad)('rejects %s as a size', (value) => {
    const ok = { contentBox: box, naturalW: 10, naturalH: 10 };
    for (const layout of [
      { ...ok, contentBox: { ...box, w: value } },
      { ...ok, contentBox: { ...box, h: value } },
      { ...ok, naturalW: value },
      { ...ok, naturalH: value },
    ]) {
      expect(() => computeRenderedMediaRect(layout)).toThrow(GeometryError);
    }
  });

  it('accepts a negative origin but not a non-finite one', () => {
    const at = (x: number) =>
      computeRenderedMediaRect({ contentBox: { ...box, x }, naturalW: 1, naturalH: 1 });
    expect(at(-50).x).toBe(-50);
    expect(() => at(NaN)).toThrow(/contentBox.x/);
  });
});

describe('clientPointToPct / pctToClientPoint', () => {
  const contain: MediaLayout = {
    contentBox: box,
    naturalW: 100,
    naturalH: 100,
    objectFit: 'contain',
  };
  const cover: MediaLayout = { ...contain, objectFit: 'cover' };

  it('maps points and includes the edges', () => {
    expect(clientPointToPct({ x: 110, y: 70 }, contain)).toEqual({
      ok: true,
      pointPct: { x: 50, y: 50 },
    });
    expect(clientPointToPct({ x: 60, y: 20 }, contain)).toEqual({
      ok: true,
      pointPct: { x: 0, y: 0 },
    });
    expect(clientPointToPct({ x: 160, y: 120 }, contain)).toEqual({
      ok: true,
      pointPct: { x: 100, y: 100 },
    });
  });

  it('reports letterbox, cropped and outside points without clamping', () => {
    expect(clientPointToPct({ x: 59.99, y: 70 }, contain)).toEqual({
      ok: false,
      reason: 'letterbox',
    });
    expect(clientPointToPct({ x: 100, y: 19 }, cover)).toEqual({ ok: false, reason: 'cropped' });
    expect(clientPointToPct({ x: 0, y: 0 }, contain)).toEqual({ ok: false, reason: 'outside' });
  });

  it('treats float noise at the edge as the edge', () => {
    const layout = { contentBox: { x: 0.1, y: 0, w: 0.2, h: 1 }, naturalW: 1, naturalH: 1 };
    const result = clientPointToPct({ x: 0.1 + 0.2, y: 1 }, layout);
    expect(result).toEqual({ ok: true, pointPct: { x: 100, y: 100 } });
  });

  it('keeps unrounded precision and round-trips', () => {
    for (const layout of [contain, cover, { ...contain, objectPosition: 'right 3.3px top 1%' }]) {
      const point = pctToClientPoint({ x: 33.333333333, y: 61.7 }, layout);
      const back = clientPointToPct(point, layout);
      expect(back.ok).toBe(true);
      if (!back.ok) continue;
      expect(back.pointPct.x).toBeCloseTo(33.333333333, 9);
      expect(back.pointPct.y).toBeCloseTo(61.7, 9);
    }
  });

  it('flags percent points hidden by cover', () => {
    expect(pctToClientPoint({ x: 50, y: 50 }, cover).visible).toBe(true);
    expect(pctToClientPoint({ x: 50, y: 5 }, cover).visible).toBe(false);
  });

  it('rejects invalid input', () => {
    expect(() => clientPointToPct({ x: NaN, y: 0 }, contain)).toThrow(GeometryError);
    expect(() => pctToClientPoint({ x: 101, y: 0 }, contain)).toThrow(ValidationError);
  });

  it('computes the visible part and box rectangles', () => {
    expect(computeVisibleMediaRect(contain)).toEqual({ x: 60, y: 20, w: 100, h: 100 });
    expect(computeVisibleMediaRect(cover)).toEqual(box);
    expect(computeVisibleMediaRect({ ...contain, objectPosition: '900px 0' })).toBeNull();
    expect(bboxPctToClientRect({ x: 10, y: 20, w: 30, h: 40 }, contain)).toEqual({
      x: 70,
      y: 40,
      w: 30,
      h: 40,
    });
    expect(bboxPctFromPoints({ x: 60, y: 10 }, { x: 20, y: 40 })).toEqual({
      x: 20,
      y: 10,
      w: 40,
      h: 30,
    });
  });
});

describe('viewport conversion', () => {
  // Phase 0 at 110% zoom: the integer viewport height is 783, the real one 783.636.
  const geometry = { bitmapW: 2880, bitmapH: 1724, cssRect: { x: 0, y: 0, w: 1309.09, h: 783.636 } };

  it('uses the bitmap to CSS ratio in both directions', () => {
    const css = bitmapPointToCss({ x: 1440, y: 1724 }, geometry);
    expect(css.x).toBeCloseTo(654.545, 9);
    expect(css.y).toBeCloseTo(783.636, 9);
    const bitmap = cssPointToBitmap(css, geometry);
    expect(bitmap.x).toBeCloseTo(1440, 9);
    expect(bitmap.y).toBeCloseTo(1724, 9);
  });

  it('honours the CSS origin', () => {
    const shifted = { bitmapW: 200, bitmapH: 100, cssRect: { x: 5, y: 7, w: 100, h: 50 } };
    expect(bitmapPointToCss({ x: 20, y: 20 }, shifted)).toEqual({ x: 15, y: 17 });
    expect(cssPointToBitmap({ x: 15, y: 17 }, shifted)).toEqual({ x: 20, y: 20 });
  });

  it('rejects broken geometry', () => {
    const bad = { ...geometry, bitmapW: 0 };
    expect(() => bitmapPointToCss({ x: 0, y: 0 }, bad)).toThrow(GeometryError);
    expect(() => cssPointToBitmap({ x: 0, y: 0 }, bad)).toThrow(GeometryError);
  });
});

describe('bboxPctToBitmapRect', () => {
  it('rounds outward and stays inside the bitmap', () => {
    const bitmap = { bitmapW: 1000, bitmapH: 333 };
    expect(bboxPctToBitmapRect({ x: 33.3, y: 50, w: 10, h: 50 }, bitmap)).toEqual({
      x: 333,
      y: 166,
      w: 100,
      h: 167,
    });
    expect(bboxPctToBitmapRect({ x: 0.05, y: 0, w: 0.1, h: 100 }, bitmap)).toEqual({
      x: 0,
      y: 0,
      w: 2,
      h: 333,
    });
  });
});
