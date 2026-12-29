import { describe, expect, it } from 'vitest';
import { GeometryError, ValidationError } from './errors.js';
import type { MediaLayout, ObjectFit } from './geometry.js';
import {
  arrowBoundsPct,
  arrowDelta,
  arrowQuadraticPoints,
  bboxPctFromPoints,
  bboxPctToBitmapRect,
  bboxPctToClientRect,
  bitmapPointToCss,
  clientPointToPct,
  computeRenderedMediaRect,
  computeVisibleMediaRect,
  cssPointToBitmap,
  flipArrow,
  MAX_ARROW_BEND,
  MIN_BOX_PCT,
  nudgeShape,
  pctToClientPoint,
  resizeBox,
} from './geometry.js';
import type { ArrowShape } from './types.js';
import { assertBBoxPct, assertShape } from './validate.js';

const box = { x: 10, y: 20, w: 200, h: 100 };

describe('computeRenderedMediaRect: object-fit', () => {
  const landscape = { naturalW: 400, naturalH: 100 };
  const portrait = { naturalW: 100, naturalH: 400 };
  const sameRatio = { naturalW: 400, naturalH: 200 };
  const small = { naturalW: 40, naturalH: 20 };

  it('computes rendered media rect for all object-fit modes and aspect ratios', () => {
    const cases: Array<[ObjectFit, string, { naturalW: number; naturalH: number }, number[]]> = [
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
    ];
    for (const [objectFit, name, natural, [x, y, w, h]] of cases) {
      expect(
        computeRenderedMediaRect({ contentBox: box, ...natural, objectFit }),
        `${objectFit}, ${name}`,
      ).toEqual({ x, y, w, h });
    }
  });

  it('defaults to fill, rejects unknown values, and keeps float precision', () => {
    expect(computeRenderedMediaRect({ contentBox: box, ...landscape })).toEqual(box);
    expect(() =>
      computeRenderedMediaRect({ contentBox: box, ...landscape, objectFit: 'zoom' as ObjectFit }),
    ).toThrow(/Unsupported object-fit "zoom"/);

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

  it('parses all supported CSS object-position forms', () => {
    const cases: Array<[string, number, number]> = [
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
    ];
    for (const [value, x, y] of cases) {
      const [gotX, gotY] = at(value);
      expect(gotX, `${value} x`).toBeCloseTo(x, 10);
      expect(gotY, `${value} y`).toBeCloseTo(y, 10);
    }
  });

  it('throws GeometryError on unsupported object-position syntax', () => {
    const unsupported = [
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
    ];
    for (const value of unsupported) {
      expect(() => at(value), value).toThrow(GeometryError);
      expect(() => at(value), value).toThrow(/Unsupported object-position/);
    }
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
  it('rejects invalid sizes and non-finite origins while allowing negative origins', () => {
    const ok = { contentBox: box, naturalW: 10, naturalH: 10 };
    for (const value of [0, -1, NaN, Infinity, -Infinity]) {
      for (const layout of [
        { ...ok, contentBox: { ...box, w: value } },
        { ...ok, contentBox: { ...box, h: value } },
        { ...ok, naturalW: value },
        { ...ok, naturalH: value },
      ]) {
        expect(() => computeRenderedMediaRect(layout), `${value}`).toThrow(GeometryError);
      }
    }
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

  it('uses the bitmap to CSS ratio in both directions and honours the CSS origin', () => {
    const css = bitmapPointToCss({ x: 1440, y: 1724 }, geometry);
    expect(css.x).toBeCloseTo(654.545, 9);
    expect(css.y).toBeCloseTo(783.636, 9);
    const bitmap = cssPointToBitmap(css, geometry);
    expect(bitmap.x).toBeCloseTo(1440, 9);
    expect(bitmap.y).toBeCloseTo(1724, 9);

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

describe('arrowQuadraticPoints', () => {
  it('computes straight and curved Bézier curves with exact B(0.5) midpoint', () => {
    const straight = arrowQuadraticPoints({ x: 10, y: 20 }, { x: 110, y: 20 }, 0, {
      headLength: 14,
    });
    expect(straight.chordLength).toBe(100);
    expect(straight.midpoint).toEqual({ x: 60, y: 20 });
    expect(straight.control).toEqual({ x: 60, y: 20 });
    expect(straight.endAngleRad).toBeCloseTo(0, 10);
    expect(straight.headLength).toBe(14);

    const curved = arrowQuadraticPoints({ x: 0, y: 0 }, { x: 100, y: 0 }, 25, { headLength: 14 });
    // Normal for +x chord is (0, 1); sagitta = 25% of 100 = 25; control = 2 * sagitta = 50.
    expect(curved.midpoint).toEqual({ x: 50, y: 25 });
    expect(curved.control).toEqual({ x: 50, y: 50 });
    const evalMid = {
      x: 0.25 * curved.start.x + 0.5 * curved.control.x + 0.25 * curved.end.x,
      y: 0.25 * curved.start.y + 0.5 * curved.control.y + 0.25 * curved.end.y,
    };
    expect(evalMid).toEqual(curved.midpoint);
    expect(curved.endAngleRad).toBeCloseTo(Math.atan2(0 - 50, 100 - 50), 10);
  });

  it('clamps bend to [-MAX_ARROW_BEND, MAX_ARROW_BEND] and auto-shortens arrowhead', () => {
    const maxPos = arrowQuadraticPoints({ x: 0, y: 0 }, { x: 100, y: 0 }, 999);
    const atLimit = arrowQuadraticPoints({ x: 0, y: 0 }, { x: 100, y: 0 }, MAX_ARROW_BEND);
    expect(maxPos).toEqual(atLimit);

    const short = arrowQuadraticPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, 0, { headLength: 20 });
    expect(short.headLength).toBeCloseTo(4.5, 10);

    const zero = arrowQuadraticPoints({ x: 5, y: 5 }, { x: 5, y: 5 }, 20);
    expect(zero.chordLength).toBe(0);
    expect(zero.headLength).toBe(0);
    expect(zero.endAngleRad).toBe(0);
    expect(zero.midpoint).toEqual({ x: 5, y: 5 });
  });

  it('rejects invalid inputs', () => {
    expect(() => arrowQuadraticPoints({ x: NaN, y: 0 }, { x: 1, y: 1 })).toThrow(GeometryError);
    expect(() => arrowQuadraticPoints({ x: 0, y: 0 }, { x: 1, y: 1 }, Infinity)).toThrow(
      GeometryError,
    );
    expect(() =>
      arrowQuadraticPoints({ x: 0, y: 0 }, { x: 1, y: 1 }, 0, { headLength: -1 }),
    ).toThrow(GeometryError);
    expect(() =>
      arrowQuadraticPoints({ x: 0, y: 0 }, { x: 1, y: 1 }, 0, { headSpreadRad: Math.PI / 2 }),
    ).toThrow(GeometryError);
  });
});

describe('arrowDelta, arrowBoundsPct, flipArrow', () => {
  it('computes 8-way screen compass direction and distance', () => {
    const cases: Array<[number, number, string]> = [
      [50, 40, 'N'],
      [60, 40, 'NE'],
      [60, 50, 'E'],
      [60, 60, 'SE'],
      [50, 60, 'S'],
      [40, 60, 'SW'],
      [40, 50, 'W'],
      [40, 40, 'NW'],
      [50, 50, 'none'],
    ];
    for (const [x, y, direction] of cases) {
      const shape: ArrowShape = { kind: 'arrow', fromPct: { x: 50, y: 50 }, toPct: { x, y } };
      const delta = arrowDelta(shape);
      const label = `(${x}, ${y}) -> ${direction}`;
      expect(delta.direction, label).toBe(direction);
      expect(delta.dx, label).toBe(x - 50);
      expect(delta.dy, label).toBe(y - 50);
      expect(delta.distance, label).toBeCloseTo(Math.hypot(x - 50, y - 50), 10);
    }
  });

  it('computes clamped arrow bounds covering endpoints and curve extrema', () => {
    const straight = arrowBoundsPct({
      kind: 'arrow',
      fromPct: { x: 20, y: 30 },
      toPct: { x: 60, y: 10 },
    });
    expect(straight).toEqual({ x: 20, y: 10, w: 40, h: 20 });

    // Horizontal arrow curving past y = 100 clamps cleanly to [0..100].
    const clamped = arrowBoundsPct({
      kind: 'arrow',
      fromPct: { x: 10, y: 90 },
      toPct: { x: 90, y: 90 },
      bend: 50,
    });
    expect(() => assertBBoxPct(clamped)).not.toThrow();
    expect(clamped).toEqual({ x: 10, y: 90, w: 80, h: 10 });

    // Diagonal arrow with bend=50 reaches x=0, y=100 at t=0.25 / t=0.75.
    const diagonal = arrowBoundsPct({
      kind: 'arrow',
      fromPct: { x: 10, y: 10 },
      toPct: { x: 90, y: 90 },
      bend: 50,
    });
    expect(() => assertBBoxPct(diagonal)).not.toThrow();
    expect(diagonal.x).toBeCloseTo(0, 9);
    expect(diagonal.y + diagonal.h).toBeCloseTo(100, 9);
  });

  it('flips arrow endpoints and negates bend while keeping the visual curve identical', () => {
    const plain: ArrowShape = {
      kind: 'arrow',
      fromPct: { x: 10, y: 20 },
      toPct: { x: 80, y: 60 },
    };
    const flippedPlain = flipArrow(plain);
    expect(flippedPlain).toEqual({
      kind: 'arrow',
      fromPct: { x: 80, y: 60 },
      toPct: { x: 10, y: 20 },
    });
    expect('bend' in flippedPlain).toBe(false);

    const curved: ArrowShape = { ...plain, bend: 20 };
    const flippedCurved = flipArrow(curved);
    expect(flippedCurved.bend).toBe(-20);
    const beforeCurve = arrowQuadraticPoints(curved.fromPct, curved.toPct, curved.bend);
    const afterCurve = arrowQuadraticPoints(
      flippedCurved.fromPct,
      flippedCurved.toPct,
      flippedCurved.bend,
    );
    expect(afterCurve.midpoint.x).toBeCloseTo(beforeCurve.midpoint.x, 10);
    expect(afterCurve.midpoint.y).toBeCloseTo(beforeCurve.midpoint.y, 10);
    expect(afterCurve.control.x).toBeCloseTo(beforeCurve.control.x, 10);
    expect(afterCurve.control.y).toBeCloseTo(beforeCurve.control.y, 10);

    // Zero bend stays positive 0 (never -0).
    expect(Object.is(flipArrow({ ...plain, bend: 0 }).bend, 0)).toBe(true);
  });
});

describe('nudgeShape and resizeBox', () => {
  it('nudges pins, boxes and arrows without shrinking boxes or distorting arrows', () => {
    expect(nudgeShape({ kind: 'pin', pointPct: { x: 98, y: 2 } }, 5, -5)).toEqual({
      kind: 'pin',
      pointPct: { x: 100, y: 0 },
    });

    const nudgedBox = nudgeShape(
      { kind: 'box', bboxPct: { x: 75, y: 10, w: 20, h: 30 } },
      20,
      -25,
    );
    expect(nudgedBox).toEqual({ kind: 'box', bboxPct: { x: 80, y: 0, w: 20, h: 30 } });

    const nudgedArrow = nudgeShape(
      { kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 90, y: 80 }, bend: 15 },
      25,
      -30,
    );
    expect(nudgedArrow).toEqual({
      kind: 'arrow',
      fromPct: { x: 20, y: 0 },
      toPct: { x: 100, y: 60 },
      bend: 15,
    });
    expect(() => assertShape(nudgedArrow)).not.toThrow();
  });

  it('resizes boxes from all four corners while enforcing minPct and [0..100] bounds', () => {
    const start = { x: 20, y: 30, w: 40, h: 30 };
    expect(resizeBox(start, 'nw', { x: 10, y: 15 })).toEqual({ x: 10, y: 15, w: 50, h: 45 });
    expect(resizeBox(start, 'ne', { x: 80, y: 20 })).toEqual({ x: 20, y: 20, w: 60, h: 40 });
    expect(resizeBox(start, 'sw', { x: 30, y: 90 })).toEqual({ x: 30, y: 30, w: 30, h: 60 });
    expect(resizeBox(start, 'se', { x: 120, y: 150 })).toEqual({ x: 20, y: 30, w: 80, h: 70 });

    // Pushing past the opposite edge stops at MIN_BOX_PCT without inverting.
    const squeezedNw = resizeBox(start, 'nw', { x: 90, y: 90 });
    expect(squeezedNw).toEqual({
      x: 60 - MIN_BOX_PCT,
      y: 60 - MIN_BOX_PCT,
      w: MIN_BOX_PCT,
      h: MIN_BOX_PCT,
    });
    const squeezedSe = resizeBox(start, 'se', { x: 5, y: 5 }, 5);
    expect(squeezedSe).toEqual({ x: 20, y: 30, w: 5, h: 5 });
    expect(() => assertBBoxPct(squeezedNw)).not.toThrow();
    expect(() => assertBBoxPct(squeezedSe)).not.toThrow();

    expect(() => resizeBox(start, 'center' as never, { x: 50, y: 50 })).toThrow(GeometryError);
    expect(() => resizeBox(start, 'se', { x: 50, y: 50 }, -1)).toThrow(GeometryError);
  });
});
