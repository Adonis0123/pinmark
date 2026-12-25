import type { BBoxPct, CapturePlugin, Rect } from '@ua/core';
import { defaultIdGen } from '@ua/core';
import { prepareDomSnapshot } from '@ua/browser';

const snapshotOf = (target: unknown) =>
  target instanceof HTMLElement ? target.dataset.snapshot : undefined;

/** Percentages of the viewport, as the scan reports them, in percentages of one area in it. */
export function toArea(
  mask: BBoxPct,
  viewport: { w: number; h: number },
  area: Rect,
): BBoxPct | null {
  const axis = (start: number, size: number, total: number, from: number, length: number) => {
    const edge = (pct: number) =>
      Math.min(100, Math.max(0, (((pct / 100) * total - from) / length) * 100));
    const low = edge(start);
    return { low, size: edge(start + size) - low };
  };
  const x = axis(mask.x, mask.w, viewport.w, area.x, area.w);
  const y = axis(mask.y, mask.h, viewport.h, area.y, area.h);
  return x.size > 0 && y.size > 0 ? { x: x.low, y: y.low, w: x.size, h: y.size } : null;
}

/**
 * What an app writes that brings its own screenshots: `data-snapshot` names a picture of the
 * element, which must have neither padding nor border. Password fields inside the element are blacked out like in the extension.
 */
export function hostSnapshot(): CapturePlugin {
  return {
    id: 'host-snapshot',
    kind: 'capture',
    supports: ['sdk'],
    canCapture: (target) => snapshotOf(target) !== undefined,
    async capture(target, signal) {
      const area = target as HTMLElement;
      const { viewport, sensitiveRects, uninspectableRects } = prepareDomSnapshot(area);
      const { x, y, width: w, height: h } = area.getBoundingClientRect();
      const inArea = (rects: BBoxPct[]) =>
        rects.flatMap((rect) => toArea(rect, viewport, { x, y, w, h }) ?? []);
      const response = await fetch(snapshotOf(area) ?? '', { signal });
      if (!response.ok) throw new Error(`Snapshot returned HTTP ${response.status}`);
      const blob = await response.blob();
      const bitmap = await createImageBitmap(blob);
      const [naturalW, naturalH] = [bitmap.width, bitmap.height];
      bitmap.close();
      return {
        frame: {
          id: defaultIdGen(),
          surface: { kind: 'media', mediaType: 'image', naturalW, naturalH },
          asset: { kind: 'blob', blob, mime: blob.type, source: 'host-callback' },
          redactionMasks: inArea(sensitiveRects),
          uninspectableRects: inArea(uninspectableRects),
        },
      };
    },
  };
}
