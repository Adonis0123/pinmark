import type { AnnotationItem, AnnotationShape } from './types.js';
import { assertShape, PCT_EPSILON } from './validate.js';

/**
 * At most one decimal, no trailing zeros. Halves round up on the decimal digits the number prints
 * as, so 84.85 gives 84.9 although its binary value is slightly below the half (`toFixed` would
 * give 84.8).
 */
export function formatPct(value: number): string {
  if (!Number.isFinite(value) || value < 0 || value > 100 + PCT_EPSILON) {
    throw new RangeError(`Percent value must be between 0 and 100, got ${value}`);
  }
  // Tiny values print in exponent notation, which the decimal shift below cannot handle.
  if (value < 0.01) return '0%';
  return `${Math.min(100, Math.round(Number(`${value}e1`)) / 10)}%`;
}

export function formatShape(shape: AnnotationShape): string {
  assertShape(shape);
  if (shape.kind === 'pin') {
    return `(x: ${formatPct(shape.pointPct.x)}, y: ${formatPct(shape.pointPct.y)})`;
  }
  const { x, y, w, h } = shape.bboxPct;
  return `(x: ${formatPct(x)}, y: ${formatPct(y)}, w: ${formatPct(w)}, h: ${formatPct(h)})`;
}

/**
 * `1. (x: 83%, y: 84.9%) comment`. Continuation lines are indented so that a multi-line comment
 * stays inside its list item and cannot open a heading or fence for the sections that follow.
 * `references` are file names that core made: `… comment [reference image: ref-1-1.png]`.
 */
export function formatItemLine(
  item: Pick<AnnotationItem, 'seq' | 'shape' | 'comment'>,
  references: readonly string[] = [],
): string {
  const marker = `${item.seq}. `;
  const comment = item.comment
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .trim()
    .replace(/\n/g, `\n${' '.repeat(marker.length)}`);
  const label = references.length === 1 ? 'reference image' : 'reference images';
  const suffix = references.length === 0 ? '' : ` [${label}: ${references.join(', ')}]`;
  return `${marker}${formatShape(item.shape)}${comment === '' ? '' : ` ${comment}`}${suffix}`;
}
