import { assertNever, GeometryError } from './errors.js';
import { parseObjectPosition } from './object-position.js';
import type { AnnotationShape, ArrowShape, BBoxPct, CaptureGeometry, PointPct } from './types.js';
import { assertBBoxPct, assertPointPct, assertShape, PCT_EPSILON } from './validate.js';

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };

export const MAX_ARROW_BEND = 50;
export const MIN_BOX_PCT = 0.5;

export type CardinalDirection = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW' | 'none';

export type ArrowDelta = {
  dx: number;
  dy: number;
  distance: number;
  direction: CardinalDirection;
};

export type ArrowCurve = {
  start: Point;
  control: Point;
  end: Point;
  midpoint: Point;
  endAngleRad: number;
  chordLength: number;
  headLength: number;
  headSpreadRad: number;
};

export type BoxCorner = 'nw' | 'ne' | 'sw' | 'se';

export const OBJECT_FITS = ['fill', 'contain', 'cover', 'none', 'scale-down'] as const;
export type ObjectFit = (typeof OBJECT_FITS)[number];

/**
 * `contentBox` is the element box minus border and padding. Its coordinate space is up to the
 * caller (client coordinates, or element-local with x = y = 0); every point and rect passed to
 * or returned from the functions below uses that same space.
 */
export type MediaLayout = {
  contentBox: Rect;
  naturalW: number;
  naturalH: number;
  /** CSS initial value: `fill`. */
  objectFit?: ObjectFit;
  /** CSS initial value: `50% 50%`. Accepts computed style strings. */
  objectPosition?: string;
};

export type PctResult =
  | { ok: true; pointPct: PointPct }
  | {
      ok: false;
      /**
       * `letterbox`: inside the content box but on empty space.
       * `cropped`: on the part of the media hidden by `object-fit`.
       * `outside`: neither on the content box nor on the media.
       */
      reason: 'letterbox' | 'cropped' | 'outside';
    };

function requireFinite(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new GeometryError(`${name} must be a finite number, got ${value}`);
  }
}

function requirePositive(value: number, name: string): void {
  requireFinite(value, name);
  if (value <= 0) throw new GeometryError(`${name} must be greater than 0, got ${value}`);
}

function requirePoint(point: Point): void {
  requireFinite(point.x, 'point.x');
  requireFinite(point.y, 'point.y');
}

function requireRect(rect: Rect, name: string): void {
  requireFinite(rect.x, `${name}.x`);
  requireFinite(rect.y, `${name}.y`);
  requirePositive(rect.w, `${name}.w`);
  requirePositive(rect.h, `${name}.h`);
}

function scaleFor(fit: ObjectFit, ratioW: number, ratioH: number): { sx: number; sy: number } {
  const contain = Math.min(ratioW, ratioH);
  switch (fit) {
    case 'fill':
      return { sx: ratioW, sy: ratioH };
    case 'contain':
      return { sx: contain, sy: contain };
    case 'cover': {
      const cover = Math.max(ratioW, ratioH);
      return { sx: cover, sy: cover };
    }
    case 'none':
      return { sx: 1, sy: 1 };
    case 'scale-down': {
      const s = Math.min(1, contain);
      return { sx: s, sy: s };
    }
    default:
      throw new GeometryError(`Unsupported object-fit "${String(fit)}"`);
  }
}

/** Rectangle of the whole media, which can be larger than the content box for cover and none. */
export function computeRenderedMediaRect(layout: MediaLayout): Rect {
  const { contentBox, naturalW, naturalH } = layout;
  requireRect(contentBox, 'contentBox');
  requirePositive(naturalW, 'naturalW');
  requirePositive(naturalH, 'naturalH');
  const position = parseObjectPosition(layout.objectPosition ?? '50% 50%');

  const { sx, sy } = scaleFor(
    layout.objectFit ?? 'fill',
    contentBox.w / naturalW,
    contentBox.h / naturalH,
  );
  // The fitted axis takes the box size as is: natural * (box / natural) can be off by one ulp.
  const w = sx === contentBox.w / naturalW ? contentBox.w : naturalW * sx;
  const h = sy === contentBox.h / naturalH ? contentBox.h : naturalH * sy;
  const rect = {
    x: contentBox.x + ((contentBox.w - w) * position.x.pct) / 100 + position.x.px,
    y: contentBox.y + ((contentBox.h - h) * position.y.pct) / 100 + position.y.px,
    w,
    h,
  };
  requireRect(rect, 'rendered media rect');
  return rect;
}

/** Part of the media the user can see, or null when `object-position` moves it out of the box. */
export function computeVisibleMediaRect(layout: MediaLayout): Rect | null {
  const media = computeRenderedMediaRect(layout);
  const box = layout.contentBox;
  const x = Math.max(media.x, box.x);
  const y = Math.max(media.y, box.y);
  const w = Math.min(media.x + media.w, box.x + box.w) - x;
  const h = Math.min(media.y + media.h, box.y + box.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** Percent of `size`, or null when outside. Values within PCT_EPSILON of an edge snap to it. */
function toPct(offset: number, size: number): number | null {
  const pct = (offset / size) * 100;
  if (pct < -PCT_EPSILON || pct > 100 + PCT_EPSILON) return null;
  return Math.min(100, Math.max(0, pct));
}

function pctWithin(point: Point, rect: Rect): PointPct | null {
  const x = toPct(point.x - rect.x, rect.w);
  const y = toPct(point.y - rect.y, rect.h);
  return x === null || y === null ? null : { x, y };
}

/** Never clamps: points off the visible media are reported, not moved. Edges are inside. */
export function clientPointToPct(point: Point, layout: MediaLayout): PctResult {
  requirePoint(point);
  const pointPct = pctWithin(point, computeRenderedMediaRect(layout));
  const inBox = pctWithin(point, layout.contentBox) !== null;
  if (pointPct !== null && inBox) return { ok: true, pointPct };
  if (pointPct !== null) return { ok: false, reason: 'cropped' };
  return { ok: false, reason: inBox ? 'letterbox' : 'outside' };
}

/** `visible` is false when the point falls on a part of the media hidden by `object-fit`. */
export function pctToClientPoint(
  pointPct: PointPct,
  layout: MediaLayout,
): Point & { visible: boolean } {
  assertPointPct(pointPct);
  const rect = computeRenderedMediaRect(layout);
  const point = {
    x: rect.x + (rect.w * pointPct.x) / 100,
    y: rect.y + (rect.h * pointPct.y) / 100,
  };
  return { ...point, visible: pctWithin(point, layout.contentBox) !== null };
}

/** Not clipped to the content box. */
export function bboxPctToClientRect(bboxPct: BBoxPct, layout: MediaLayout): Rect {
  assertBBoxPct(bboxPct);
  const rect = computeRenderedMediaRect(layout);
  return {
    x: rect.x + (rect.w * bboxPct.x) / 100,
    y: rect.y + (rect.h * bboxPct.y) / 100,
    w: (rect.w * bboxPct.w) / 100,
    h: (rect.h * bboxPct.h) / 100,
  };
}

/** Box between two drag corners given in any order. */
export function bboxPctFromPoints(a: PointPct, b: PointPct): BBoxPct {
  assertPointPct(a);
  assertPointPct(b);
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x, b.x) - x, h: Math.max(a.y, b.y) - y };
}

export function assertCaptureGeometry(geometry: CaptureGeometry): void {
  requirePositive(geometry.bitmapW, 'bitmapW');
  requirePositive(geometry.bitmapH, 'bitmapH');
  requireRect(geometry.cssRect, 'cssRect');
}

/** Scale comes from the real bitmap size, not from the device pixel ratio. */
export function bitmapPointToCss(point: Point, geometry: CaptureGeometry): Point {
  requirePoint(point);
  assertCaptureGeometry(geometry);
  const { bitmapW, bitmapH, cssRect } = geometry;
  return {
    x: cssRect.x + point.x / (bitmapW / cssRect.w),
    y: cssRect.y + point.y / (bitmapH / cssRect.h),
  };
}

export function cssPointToBitmap(point: Point, geometry: CaptureGeometry): Point {
  requirePoint(point);
  assertCaptureGeometry(geometry);
  const { bitmapW, bitmapH, cssRect } = geometry;
  return {
    x: (point.x - cssRect.x) * (bitmapW / cssRect.w),
    y: (point.y - cssRect.y) * (bitmapH / cssRect.h),
  };
}

/**
 * Whole-pixel rectangle for masks and crops. Rounds outward so that a mask never leaves a partly
 * covered pixel row, and stays inside the bitmap.
 */
export function bboxPctToBitmapRect(
  bboxPct: BBoxPct,
  bitmap: { bitmapW: number; bitmapH: number },
): Rect {
  assertBBoxPct(bboxPct);
  requirePositive(bitmap.bitmapW, 'bitmapW');
  requirePositive(bitmap.bitmapH, 'bitmapH');
  const axis = (start: number, size: number, total: number) => {
    // Without the tolerance, 33.3% of 1000 px (333.00000000000006) would grow by a whole pixel.
    const from = Math.max(0, Math.floor((start / 100) * total + PCT_EPSILON));
    const to = Math.min(total, Math.ceil(((start + size) / 100) * total - PCT_EPSILON));
    return { from, size: Math.max(0, to - from) };
  };
  const x = axis(bboxPct.x, bboxPct.w, bitmap.bitmapW);
  const y = axis(bboxPct.y, bboxPct.h, bitmap.bitmapH);
  return { x: x.from, y: y.from, w: x.size, h: y.size };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const DEFAULT_HEAD_LENGTH = 12;
const DEFAULT_HEAD_SPREAD_RAD = Math.PI / 6;
const COMPASS_DIRS: readonly CardinalDirection[] = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];

/**
 * Shared quadratic Bézier arrow geometry so SVG UI and Canvas 2D compositor draw 1:1 identical
 * curves and arrowheads in pct, CSS px, or bitmap px.
 */
export function arrowQuadraticPoints(
  start: Point,
  end: Point,
  bend = 0,
  options?: { headLength?: number; headSpreadRad?: number },
): ArrowCurve {
  requirePoint(start);
  requirePoint(end);
  requireFinite(bend, 'bend');
  const requestedHead = options?.headLength ?? DEFAULT_HEAD_LENGTH;
  requireFinite(requestedHead, 'headLength');
  if (requestedHead < 0) {
    throw new GeometryError(`headLength must be non-negative, got ${requestedHead}`);
  }
  const headSpreadRad = options?.headSpreadRad ?? DEFAULT_HEAD_SPREAD_RAD;
  requireFinite(headSpreadRad, 'headSpreadRad');
  if (headSpreadRad <= 0 || headSpreadRad >= Math.PI / 2) {
    throw new GeometryError(`headSpreadRad must be in (0, PI/2), got ${headSpreadRad}`);
  }

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const chordLength = Math.hypot(dx, dy);
  const midChordX = (start.x + end.x) / 2;
  const midChordY = (start.y + end.y) / 2;
  const clampedBend = clamp(bend, -MAX_ARROW_BEND, MAX_ARROW_BEND);
  const nx = chordLength > 0 ? -dy / chordLength : 0;
  const ny = chordLength > 0 ? dx / chordLength : 0;
  const sagitta = (clampedBend / 100) * chordLength;

  const midpoint: Point = { x: midChordX + nx * sagitta, y: midChordY + ny * sagitta };
  // Placing the quadratic control at 2*sagitta from the chord midpoint makes B(0.5) === midpoint.
  const control: Point = { x: midChordX + nx * 2 * sagitta, y: midChordY + ny * 2 * sagitta };
  const endAngleRad =
    chordLength === 0
      ? 0
      : clampedBend === 0
        ? Math.atan2(dy, dx)
        : Math.atan2(end.y - control.y, end.x - control.x);
  const headLength = Math.min(requestedHead, chordLength * 0.45);

  return {
    start: { x: start.x, y: start.y },
    control,
    end: { x: end.x, y: end.y },
    midpoint,
    endAngleRad,
    chordLength,
    headLength,
    headSpreadRad,
  };
}

/** Signed offset and 8-way screen-coordinate compass direction (`-y` is `'N'`). */
export function arrowDelta(shape: ArrowShape): ArrowDelta {
  assertShape(shape);
  const dx = shape.toPct.x - shape.fromPct.x;
  const dy = shape.toPct.y - shape.fromPct.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= PCT_EPSILON) return { dx, dy, distance, direction: 'none' };
  const octant = ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
  return { dx, dy, distance, direction: COMPASS_DIRS[octant]! };
}

function quadExtrema1D(p0: number, p1: number, p2: number): [number, number] {
  const values = [p0, p2, 0.25 * p0 + 0.5 * p1 + 0.25 * p2];
  const denom = p0 - 2 * p1 + p2;
  if (denom !== 0) {
    const t = (p0 - p1) / denom;
    if (t > 0 && t < 1) {
      const mt = 1 - t;
      values.push(mt * mt * p0 + 2 * mt * t * p1 + t * t * p2);
    }
  }
  return [Math.min(...values), Math.max(...values)];
}

/** Tight clamped `[0..100]` bounding box covering `fromPct`, `toPct`, and the arrow curve. */
export function arrowBoundsPct(shape: ArrowShape): BBoxPct {
  assertShape(shape);
  const { start, control, end } = arrowQuadraticPoints(shape.fromPct, shape.toPct, shape.bend ?? 0);
  const [rawMinX, rawMaxX] = quadExtrema1D(start.x, control.x, end.x);
  const [rawMinY, rawMaxY] = quadExtrema1D(start.y, control.y, end.y);
  const x = clamp(rawMinX, 0, 100);
  const y = clamp(rawMinY, 0, 100);
  const maxX = clamp(rawMaxX, 0, 100);
  const maxY = clamp(rawMaxY, 0, 100);
  return { x, y, w: Math.max(0, maxX - x), h: Math.max(0, maxY - y) };
}

/** Swaps endpoints and negates `bend` so the visual curve stays in place while reversing direction. */
export function flipArrow(shape: ArrowShape): ArrowShape {
  assertShape(shape);
  if (shape.bend === undefined) {
    return { kind: 'arrow', fromPct: { ...shape.toPct }, toPct: { ...shape.fromPct } };
  }
  return {
    kind: 'arrow',
    fromPct: { ...shape.toPct },
    toPct: { ...shape.fromPct },
    bend: shape.bend === 0 ? 0 : -shape.bend,
  };
}

/** Translates any shape within `[0..100]` without shrinking boxes or arrows. */
export function nudgeShape(shape: AnnotationShape, dxPct: number, dyPct: number): AnnotationShape {
  assertShape(shape);
  requireFinite(dxPct, 'dxPct');
  requireFinite(dyPct, 'dyPct');
  switch (shape.kind) {
    case 'pin':
      return {
        kind: 'pin',
        pointPct: {
          x: clamp(shape.pointPct.x + dxPct, 0, 100),
          y: clamp(shape.pointPct.y + dyPct, 0, 100),
        },
      };
    case 'box': {
      const { x, y, w, h } = shape.bboxPct;
      return {
        kind: 'box',
        bboxPct: {
          x: clamp(x + dxPct, 0, Math.max(0, 100 - w)),
          y: clamp(y + dyPct, 0, Math.max(0, 100 - h)),
          w,
          h,
        },
      };
    }
    case 'arrow': {
      const { fromPct, toPct, bend } = shape;
      const minX = Math.min(fromPct.x, toPct.x);
      const maxX = Math.max(fromPct.x, toPct.x);
      const minY = Math.min(fromPct.y, toPct.y);
      const maxY = Math.max(fromPct.y, toPct.y);
      const dx = clamp(dxPct, -minX, 100 - maxX);
      const dy = clamp(dyPct, -minY, 100 - maxY);
      return {
        kind: 'arrow',
        fromPct: { x: clamp(fromPct.x + dx, 0, 100), y: clamp(fromPct.y + dy, 0, 100) },
        toPct: { x: clamp(toPct.x + dx, 0, 100), y: clamp(toPct.y + dy, 0, 100) },
        ...(bend !== undefined && { bend }),
      };
    }
    default:
      return assertNever(shape);
  }
}

/** Resizes a box from one corner while keeping the opposite corner anchored and `w,h >= minPct`. */
export function resizeBox(
  bbox: BBoxPct,
  corner: BoxCorner,
  targetPct: PointPct,
  minPct: number = MIN_BOX_PCT,
): BBoxPct {
  assertBBoxPct(bbox);
  requirePoint(targetPct);
  requireFinite(minPct, 'minPct');
  if (minPct < 0 || minPct > 100) {
    throw new GeometryError(`minPct must be between 0 and 100, got ${minPct}`);
  }
  if (corner !== 'nw' && corner !== 'ne' && corner !== 'sw' && corner !== 'se') {
    throw new GeometryError(`Unsupported box corner "${String(corner)}"`);
  }

  const tx = clamp(targetPct.x, 0, 100);
  const ty = clamp(targetPct.y, 0, 100);
  let left = bbox.x;
  let right = bbox.x + bbox.w;
  let top = bbox.y;
  let bottom = bbox.y + bbox.h;

  if (corner === 'nw' || corner === 'sw') {
    right = Math.min(100, Math.max(right, minPct));
    left = clamp(tx, 0, right - minPct);
  } else {
    left = Math.max(0, Math.min(left, 100 - minPct));
    right = clamp(tx, left + minPct, 100);
  }

  if (corner === 'nw' || corner === 'ne') {
    bottom = Math.min(100, Math.max(bottom, minPct));
    top = clamp(ty, 0, bottom - minPct);
  } else {
    top = Math.max(0, Math.min(top, 100 - minPct));
    bottom = clamp(ty, top + minPct, 100);
  }

  return { x: left, y: top, w: right - left, h: bottom - top };
}
