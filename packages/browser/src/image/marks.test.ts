import type { Point } from '@ua/core';
import { describe, expect, it } from 'vitest';
import { layoutMarks } from './marks.js';
import type { MarkItem, MarkLayout } from './marks.js';

const pin = (seq: number, x: number, y: number): MarkItem => ({
  seq,
  shape: { kind: 'pin', pointPct: { x, y } },
});
const box = (seq: number, x: number, y: number, w: number, h: number): MarkItem => ({
  seq,
  shape: { kind: 'box', bboxPct: { x, y, w, h } },
});
const arrow = (
  seq: number,
  from: [number, number],
  to: [number, number],
  bend?: number,
): MarkItem => ({
  seq,
  shape: {
    kind: 'arrow',
    fromPct: { x: from[0], y: from[1] },
    toPct: { x: to[0], y: to[1] },
    ...(bend !== undefined && { bend }),
  },
});
const ring = (mark: MarkLayout) => mark.label.r + mark.outline;
const gap = (a: MarkLayout, b: MarkLayout) =>
  Math.hypot(a.label.cx - b.label.cx, a.label.cy - b.label.cy) - ring(a) - ring(b);
const clearance = (mark: MarkLayout, p: Point) =>
  Math.hypot(mark.label.cx - p.x, mark.label.cy - p.y) - ring(mark);

function expectInside(mark: MarkLayout, size: { width: number; height: number }) {
  const { cx, cy } = mark.label;
  const r = ring(mark) - 1e-9;
  expect(cx - r).toBeGreaterThanOrEqual(0);
  expect(cy - r).toBeGreaterThanOrEqual(0);
  expect(cx + r).toBeLessThanOrEqual(size.width);
  expect(cy + r).toBeLessThanOrEqual(size.height);
}

describe('layoutMarks for pins', () => {
  const positions = [0, 50, 100].flatMap((x) => [0, 50, 100].map((y) => [x, y] as const));
  const sizes = [
    { width: 1000, height: 800 },
    { width: 5760, height: 3240 },
    { width: 60, height: 60 },
    { width: 1000, height: 20 },
    { width: 20, height: 1000 },
  ];

  it('keeps the label inside and off the target across all bitmap sizes and positions', () => {
    for (const size of sizes) {
      for (const [x, y] of positions) {
        const label = `${size.width}x${size.height} (${x},${y})`;
        const [mark] = layoutMarks([pin(1, x, y)], size);
        const target = { x: (x / 100) * size.width, y: (y / 100) * size.height };
        expectInside(mark!, size);
        expect(clearance(mark!, target), label).toBeGreaterThan(0);
        const { from, to } = mark!.leader!;
        expect(Math.hypot(from.x - target.x, from.y - target.y), label).toBeGreaterThan(0);
        const { cx, cy, r } = mark!.label;
        expect(Math.hypot(to.x - cx, to.y - cy), label).toBeCloseTo(r);
      }
    }
  });

  it('prefers up-right and switches side near the corner', () => {
    const size = { width: 1000, height: 800 };
    const [middle, corner] = [pin(1, 50, 50), pin(2, 100, 0)].map(
      (item) => layoutMarks([item], size)[0]!,
    );
    expect(middle!.label.cx).toBeGreaterThan(500);
    expect(middle!.label.cy).toBeLessThan(400);
    expect(corner!.label.cx).toBeLessThan(1000);
    expect(corner!.label.cy).toBeGreaterThan(0);
  });

  it('separates labels of neighbouring and identical pins, and keeps off other targets', () => {
    const size = { width: 1000, height: 800 };
    const items = [pin(1, 50, 50), pin(2, 51, 50), pin(3, 50, 50), pin(4, 52, 47)];
    const marks = layoutMarks(items, size);
    marks.forEach((a, i) => {
      for (const b of marks.slice(i + 1)) expect(gap(a, b)).toBeGreaterThan(0);
      for (const { shape } of items) {
        if (shape.kind !== 'pin') continue;
        const target = { x: shape.pointPct.x * 10, y: shape.pointPct.y * 8 };
        expect(clearance(a, target)).toBeGreaterThan(0);
      }
    });
  });
});

describe('layoutMarks for boxes', () => {
  const size = { width: 1000, height: 800 };

  it('puts the badge outside of a box in the middle', () => {
    const [mark] = layoutMarks([box(1, 30, 30, 20, 20)], size);
    expect(mark!.box).toEqual({ x: 300, y: 240, w: 200, h: 160 });
    expect(mark!.leader).toBeUndefined();
    expect(mark!.label.cx).toBeLessThan(300);
    expect(mark!.label.cy).toBeLessThan(240);
  });

  it('keeps stroke and badge inside for full, corner, and zero-area boxes', () => {
    for (const [x, y, w, h] of [
      [0, 0, 100, 100],
      [0, 0, 10, 10],
      [90, 90, 10, 10],
      [100, 100, 0, 0],
    ] as const) {
      const label = `${x},${y},${w},${h}`;
      const [mark] = layoutMarks([box(1, x, y, w, h)], size);
      expectInside(mark!, size);
      const rect = mark!.box!;
      const half = mark!.lineWidth / 2 + mark!.outline - 1e-9;
      expect(rect.x - half, label).toBeGreaterThanOrEqual(0);
      expect(rect.y - half, label).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.w + half, label).toBeLessThanOrEqual(size.width);
      expect(rect.y + rect.h + half, label).toBeLessThanOrEqual(size.height);
    }
  });

  it('separates the badges of identical boxes and of a pin at the corner', () => {
    const marks = layoutMarks(
      [pin(1, 30, 30), box(2, 30, 30, 20, 20), box(3, 30, 30, 20, 20)],
      size,
    );
    expect(marks.map((m) => m.seq)).toEqual([1, 2, 3]);
    marks.forEach((a, i) => {
      for (const b of marks.slice(i + 1)) expect(gap(a, b)).toBeGreaterThan(0);
      expect(clearance(a, { x: 300, y: 240 })).toBeGreaterThan(0);
    });
  });
});

describe('layoutMarks edge cases', () => {
  it('returns nothing for no items and stays finite and inside on tiny or narrow bitmaps', () => {
    expect(layoutMarks([], { width: 100, height: 100 })).toEqual([]);
    for (const size of [
      { width: 1, height: 1 },
      { width: 1, height: 500 },
    ]) {
      const marks = layoutMarks([pin(1, 50, 50), box(2, 0, 0, 100, 100)], size);
      for (const mark of marks) {
        expectInside(mark, size);
        expect(JSON.stringify(mark), `${size.width}x${size.height}`).not.toContain('null');
      }
    }
  });

  it('rejects an empty bitmap and invalid shapes', () => {
    expect(() => layoutMarks([], { width: 0, height: 10 })).toThrow(/positive/);
    expect(() => layoutMarks([pin(1, 120, 0)], { width: 10, height: 10 })).toThrow(/between/);
    expect(() => layoutMarks([arrow(1, [10, 10], [50, 50], 80)], { width: 100, height: 100 })).toThrow();
  });
});

describe('layoutMarks for arrows', () => {
  const size = { width: 1000, height: 800 };

  it('computes quadratic curve metrics in bitmap pixels and places badge near tail, clear of head', () => {
    const [straight, bent] = layoutMarks(
      [arrow(1, [20, 50], [60, 50]), arrow(2, [20, 20], [80, 20], 25)],
      size,
    );
    expect(straight!.arrow).toBeDefined();
    expect(straight!.leader).toBeUndefined();
    expect(straight!.arrow!.start).toEqual({ x: 200, y: 400 });
    expect(straight!.arrow!.end).toEqual({ x: 600, y: 400 });
    expect(straight!.arrow!.control).toEqual({ x: 400, y: 400 });
    expect(straight!.arrow!.headLength).toBeCloseTo(straight!.label.r * 1.15);
    expectInside(straight!, size);
    // Placed behind the tail (left of x=200) rather than over the shaft or arrowhead.
    expect(straight!.label.cx).toBeLessThan(200);
    expect(clearance(straight!, straight!.arrow!.end)).toBeGreaterThan(0);

    expect(bent!.arrow!.control.y).not.toBe(160);
    expect(bent!.arrow!.midpoint.y).not.toBe(160);
    expectInside(bent!, size);
    expect(clearance(bent!, bent!.arrow!.end)).toBeGreaterThan(0);
    expect(gap(straight!, bent!)).toBeGreaterThan(0);
  });

  it('avoids overlapping arrowheads, other labels, and leaders in mixed layouts', () => {
    const items = [
      pin(1, 20, 50),
      arrow(2, [20, 50], [35, 50]),
      arrow(3, [20, 50], [20, 70], -20),
      box(4, 15, 45, 25, 25),
    ];
    const marks = layoutMarks(items, size);
    expect(marks.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    marks.forEach((a, i) => {
      expectInside(a, size);
      for (const b of marks.slice(i + 1)) expect(gap(a, b)).toBeGreaterThan(0);
      expect(clearance(a, { x: 350, y: 400 })).toBeGreaterThan(0);
      expect(clearance(a, { x: 200, y: 560 })).toBeGreaterThan(0);
    });
  });

  it('stays finite and inside for corner and zero-length arrows across bitmap sizes', () => {
    for (const s of [
      { width: 1000, height: 800 },
      { width: 40, height: 40 },
      { width: 1, height: 1 },
    ]) {
      const marks = layoutMarks(
        [
          arrow(1, [0, 0], [50, 50]),
          arrow(2, [100, 100], [50, 50], 30),
          arrow(3, [50, 50], [50, 50]),
        ],
        s,
      );
      for (const mark of marks) {
        expectInside(mark, s);
        expect(mark.arrow, `${s.width}x${s.height}`).toBeDefined();
        expect(JSON.stringify(mark), `${s.width}x${s.height}`).not.toContain('null');
      }
    }
  });
});
