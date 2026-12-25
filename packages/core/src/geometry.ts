import { GeometryError } from './errors.js';
import { parseObjectPosition } from './object-position.js';
import type { BBoxPct, CaptureGeometry, PointPct } from './types.js';
import { assertBBoxPct, assertPointPct, PCT_EPSILON } from './validate.js';

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };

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
