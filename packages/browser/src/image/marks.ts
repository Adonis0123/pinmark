import { assertShape, GeometryError } from '@ua/core';
import type { AnnotationItem, Point, Rect } from '@ua/core';
import type { BitmapSize } from './pixels.js';

export const MARK_COLOR = '#2563EB';
export const MARK_OUTLINE_COLOR = '#FFFFFF';

export type MarkItem = Pick<AnnotationItem, 'seq' | 'shape'>;

/** Everything needed to draw one mark, in bitmap pixels. */
export type MarkLayout = {
  seq: number;
  /** Blue disc. The white ring of width `outline` is drawn outside of `r`. */
  label: { cx: number; cy: number; r: number };
  outline: number;
  lineWidth: number;
  /** Pins only. Starts next to the target, never on it. */
  leader?: { from: Point; to: Point };
  /** Boxes only. Centre line of the stroke. */
  box?: Rect;
};

type Metrics = { r: number; ring: number; outline: number; lineWidth: number; gap: number };
type Candidate = Point & { cost: number };
type Obstacles = { labels: Point[]; targets: Point[]; leaders: Array<{ from: Point; to: Point }> };

const OVERLAP_COST = 1000;
const COVERS_TARGET_COST = 500;
const CROSSES_LEADER_COST = 50;
const RINGS = 8;
/** Up-right first, matching the tail direction of the pin bubble in the UI. */
const ANGLES = [-45, -135, 45, 135, -90, 0, 180, 90, -22.5, -67.5, -112.5, -157.5, 22.5, 67.5, 112.5, 157.5];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function metricsFor({ width, height }: BitmapSize): Metrics {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  // The caps leave room beside a target in the centre of small and of very narrow images.
  const r = Math.min(clamp(long * 0.016, 10, 44), short / 2.6, long / 6);
  const outline = r * 0.14;
  return { r, ring: r + outline, outline, lineWidth: r * 0.18, gap: r * 0.9 };
}

function distanceToSegment(p: Point, { from, to }: { from: Point; to: Point }): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lengthSq = dx * dx + dy * dy;
  const t =
    lengthSq === 0 ? 0 : clamp(((p.x - from.x) * dx + (p.y - from.y) * dy) / lengthSq, 0, 1);
  return distance(p, { x: from.x + t * dx, y: from.y + t * dy });
}

function clampInside(p: Point, size: BitmapSize, m: Metrics): Point {
  return {
    x: clamp(p.x, m.ring, size.width - m.ring),
    y: clamp(p.y, m.ring, size.height - m.ring),
  };
}

function leaderFor(target: Point, label: Point, m: Metrics) {
  const d = distance(target, label);
  if (d <= m.ring) return undefined;
  const at = (offset: number) => ({
    x: target.x + ((label.x - target.x) * offset) / d,
    y: target.y + ((label.y - target.y) * offset) / d,
  });
  return { from: at(Math.min(m.gap * 0.35, (d - m.ring) / 2)), to: at(d - m.r) };
}

function pinCandidates(target: Point, size: BitmapSize, m: Metrics): Candidate[] {
  const candidates: Candidate[] = [];
  for (let ring = 0; ring < RINGS; ring++) {
    const d = m.ring + m.gap + ring * m.r * 1.2;
    ANGLES.forEach((angle, order) => {
      const rad = (angle * Math.PI) / 180;
      const ideal = { x: target.x + d * Math.cos(rad), y: target.y + d * Math.sin(rad) };
      const p = clampInside(ideal, size, m);
      // Clamping pushes the label towards the target near an edge; keep it clear of the target.
      if (distance(p, target) < m.ring + m.gap / 2) return;
      const moved = distance(p, ideal) > 1e-9 ? 0.5 : 0;
      candidates.push({ ...p, cost: ring + moved + order * 0.01 });
    });
  }
  if (candidates.length === 0) {
    // Only on images of a few pixels: take the corner farthest from the target.
    const corner = {
      x: target.x < size.width / 2 ? size.width : 0,
      y: target.y < size.height / 2 ? size.height : 0,
    };
    candidates.push({ ...clampInside(corner, size, m), cost: 0 });
  }
  return candidates;
}

function badgeCandidates(box: Rect, size: BitmapSize, m: Metrics): Candidate[] {
  const out = m.ring * Math.SQRT1_2 + m.lineWidth;
  const corners = [
    { x: box.x, y: box.y, dx: -1, dy: -1 },
    { x: box.x + box.w, y: box.y, dx: 1, dy: -1 },
    { x: box.x, y: box.y + box.h, dx: -1, dy: 1 },
    { x: box.x + box.w, y: box.y + box.h, dx: 1, dy: 1 },
  ];
  const candidates: Candidate[] = [];
  const push = (ideal: Point, cost: number) => {
    const p = clampInside(ideal, size, m);
    candidates.push({ ...p, cost: cost + (distance(p, ideal) > 1e-9 ? 4 : 0) });
  };
  corners.forEach((c, i) => {
    push({ x: c.x + c.dx * out, y: c.y + c.dy * out }, i * 0.1);
    push({ x: c.x, y: c.y }, 2 + i * 0.1);
    push({ x: c.x - c.dx * out, y: c.y - c.dy * out }, 3 + i * 0.1);
    // Further positions along the edge, for boxes that share a corner.
    for (let step = 1; step <= 6; step++) {
      push({ x: c.x - c.dx * step * m.ring * 2.4, y: c.y + c.dy * out }, 5 + step + i * 0.1);
    }
  });
  return candidates;
}

function pickBest(candidates: Candidate[], o: Obstacles, m: Metrics, own?: Point): Point {
  let best = candidates[0]!;
  let bestCost = Infinity;
  for (const c of candidates) {
    let cost = c.cost;
    for (const label of o.labels) if (distance(c, label) < m.ring * 2.1) cost += OVERLAP_COST;
    for (const target of o.targets) {
      if (target !== own && distance(c, target) < m.ring * 1.1) cost += COVERS_TARGET_COST;
    }
    for (const leader of o.leaders) {
      if (distanceToSegment(c, leader) < m.ring) cost += CROSSES_LEADER_COST;
    }
    if (own) {
      const leader = { from: own, to: c };
      for (const label of o.labels) {
        if (distanceToSegment(label, leader) < m.ring) cost += CROSSES_LEADER_COST;
      }
    }
    if (cost < bestCost) [best, bestCost] = [c, cost];
  }
  return { x: best.x, y: best.y };
}

function strokeRect(shape: { x: number; y: number; w: number; h: number }, size: BitmapSize, m: Metrics): Rect {
  // Keeps the outer half of the stroke visible when the box touches the image edge.
  const inset = Math.min(m.lineWidth / 2 + m.outline, size.width / 2, size.height / 2);
  const axis = (start: number, length: number, total: number) => {
    const from = clamp((start / 100) * total, inset, total - inset);
    const to = clamp(((start + length) / 100) * total, inset, total - inset);
    return { from, length: to - from };
  };
  const x = axis(shape.x, shape.w, size.width);
  const y = axis(shape.y, shape.h, size.height);
  return { x: x.from, y: y.from, w: x.length, h: y.length };
}

/** Places numbered labels beside their targets. The result keeps the order of `items`. */
export function layoutMarks(items: readonly MarkItem[], size: BitmapSize): MarkLayout[] {
  if (!(size.width > 0 && size.height > 0)) throw new GeometryError('Bitmap size must be positive');
  const m = metricsFor(size);
  const targets = items.map(({ shape }) => {
    assertShape(shape);
    if (shape.kind !== 'pin') return undefined;
    return {
      x: (shape.pointPct.x / 100) * size.width,
      y: (shape.pointPct.y / 100) * size.height,
    };
  });
  const obstacles: Obstacles = {
    labels: [],
    targets: targets.filter((t) => t !== undefined),
    leaders: [],
  };
  const common = { outline: m.outline, lineWidth: m.lineWidth };
  const layouts = new Map<number, MarkLayout>();

  // Boxes first: their badge has few good positions, pins can go anywhere around the target.
  items.forEach(({ seq, shape }, i) => {
    if (shape.kind !== 'box') return;
    const box = strokeRect(shape.bboxPct, size, m);
    const at = pickBest(badgeCandidates(box, size, m), obstacles, m);
    obstacles.labels.push(at);
    layouts.set(i, { seq, label: { cx: at.x, cy: at.y, r: m.r }, ...common, box });
  });
  items.forEach(({ seq }, i) => {
    const target = targets[i];
    if (!target) return;
    const at = pickBest(pinCandidates(target, size, m), obstacles, m, target);
    obstacles.labels.push(at);
    const leader = leaderFor(target, at, m);
    if (leader) obstacles.leaders.push(leader);
    layouts.set(i, {
      seq,
      label: { cx: at.x, cy: at.y, r: m.r },
      ...common,
      ...(leader && { leader }),
    });
  });
  return items.map((_, i) => layouts.get(i)!);
}
