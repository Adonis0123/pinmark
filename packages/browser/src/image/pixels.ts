import { assertBBoxPct, bboxPctToBitmapRect, GeometryError } from '@ua/core';
import type { BBoxPct, Rect, RedactionMaskRect } from '@ua/core';

export type BitmapSize = { width: number; height: number };

const toCore = (size: BitmapSize) => ({ bitmapW: size.width, bitmapH: size.height });

/**
 * Whole-pixel rectangles to black out, rounded outward. Every mask is validated before any is
 * returned. Zero-area masks are skipped: outward rounding would turn them into a 1 px line.
 */
export function maskPixelRects(masks: readonly RedactionMaskRect[], size: BitmapSize): Rect[] {
  for (const mask of masks) assertBBoxPct(mask);
  return masks
    .filter((mask) => mask.w > 0 && mask.h > 0)
    .map((mask) => bboxPctToBitmapRect(mask, toCore(size)))
    .filter((rect) => rect.w > 0 && rect.h > 0);
}

/** Overwrites the masked RGBA pixels with opaque black, in place. */
export function blackoutPixels(
  pixels: Uint8ClampedArray,
  size: BitmapSize,
  masks: readonly RedactionMaskRect[],
): void {
  if (pixels.length !== size.width * size.height * 4) {
    throw new GeometryError('Pixel buffer does not match the bitmap size');
  }
  for (const rect of maskPixelRects(masks, size)) {
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      const row = y * size.width;
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        pixels.set([0, 0, 0, 255], (row + x) * 4);
      }
    }
  }
}

/**
 * Pixel rectangle of a crop: rounded outward like masks, then grown by `padding` px and cut at the
 * bitmap edges. Throws when nothing is left, because an empty image cannot be encoded.
 */
export function cropPixelRect(region: BBoxPct, size: BitmapSize, padding = 0): Rect {
  if (!Number.isFinite(padding) || padding < 0) {
    throw new GeometryError(`Crop padding must be a non-negative number, got ${padding}`);
  }
  const base = bboxPctToBitmapRect(region, toCore(size));
  const grow = Math.ceil(padding);
  const x = Math.max(0, base.x - grow);
  const y = Math.max(0, base.y - grow);
  const w = Math.min(size.width, base.x + base.w + grow) - x;
  const h = Math.min(size.height, base.y + base.h + grow) - y;
  if (w <= 0 || h <= 0) throw new GeometryError('Crop region is empty');
  return { x, y, w, h };
}
