import type { BBoxPct } from '@ua/core';

/**
 * At most `max` rectangles. The surplus is covered by one box around it: dropping any of them
 * would show something that has to stay hidden.
 */
export function mergeRects(rects: readonly BBoxPct[], max: number): BBoxPct[] {
  if (rects.length <= max) return [...rects];
  const kept = rects.slice(0, max - 1);
  const rest = rects.slice(max - 1);
  const x = Math.min(...rest.map((r) => r.x));
  const y = Math.min(...rest.map((r) => r.y));
  const right = Math.min(100, Math.max(...rest.map((r) => r.x + r.w)));
  const bottom = Math.min(100, Math.max(...rest.map((r) => r.y + r.h)));
  return [...kept, { x, y, w: right - x, h: bottom - y }];
}
