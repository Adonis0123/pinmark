import type { ImageAsset, ImageCompositor, RedactionMaskRect } from '@ua/core';
import { ImageUnreadableError } from './errors.js';
import { layoutMarks, MARK_COLOR, MARK_OUTLINE_COLOR } from './marks.js';
import type { MarkLayout } from './marks.js';
import { blackoutPixels, cropPixelRect } from './pixels.js';

export type ImageCompositorOptions = {
  /** Extra context around a crop, in bitmap pixels. Default 0. */
  cropPadding?: number;
};

type Surface = { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D };

function createSurface(width: number, height: number): Surface {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('OffscreenCanvas 2D context is not available');
  return { canvas, ctx };
}

/** Decodes into a fresh canvas and blacks out the masks before anyone else can draw or read. */
async function drawRedacted(
  asset: ImageAsset,
  masks: readonly RedactionMaskRect[],
  signal: AbortSignal,
): Promise<Surface> {
  signal.throwIfAborted();
  if (asset.kind === 'url') throw new ImageUnreadableError(asset.reason);
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(asset.blob, { imageOrientation: 'from-image' });
  } catch (cause) {
    throw new ImageUnreadableError('decode', { cause });
  }
  try {
    signal.throwIfAborted();
    const { width, height } = bitmap;
    const surface = createSurface(width, height);
    surface.ctx.drawImage(bitmap, 0, 0);
    if (masks.length > 0) {
      const image = surface.ctx.getImageData(0, 0, width, height);
      blackoutPixels(image.data, { width, height }, masks);
      surface.ctx.putImageData(image, 0, 0);
    }
    return surface;
  } finally {
    bitmap.close();
  }
}

async function toPng({ canvas }: Surface, signal: AbortSignal): Promise<Blob> {
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  signal.throwIfAborted();
  return blob;
}

function strokeTwice(ctx: OffscreenCanvasRenderingContext2D, mark: MarkLayout, path: () => void) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [color, width] of [
    [MARK_OUTLINE_COLOR, mark.lineWidth + mark.outline * 2],
    [MARK_COLOR, mark.lineWidth],
  ] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    path();
    ctx.stroke();
  }
}

function drawLabel(ctx: OffscreenCanvasRenderingContext2D, mark: MarkLayout): void {
  const { cx, cy, r } = mark.label;
  for (const [color, radius] of [
    [MARK_OUTLINE_COLOR, r + mark.outline],
    [MARK_COLOR, r],
  ] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  const text = String(mark.seq);
  const size = r * ([1.25, 1.05, 0.8][text.length - 1] ?? 2.2 / text.length);
  ctx.font = `600 ${size}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = MARK_OUTLINE_COLOR;
  // Centres the glyph itself; `middle` centres the em box, which sits visibly off for digits.
  const box = ctx.measureText(text);
  ctx.fillText(text, cx, cy + (box.actualBoundingBoxAscent - box.actualBoundingBoxDescent) / 2);
}

function drawMarks(ctx: OffscreenCanvasRenderingContext2D, marks: readonly MarkLayout[]): void {
  for (const mark of marks) {
    const { box, leader } = mark;
    if (box) strokeTwice(ctx, mark, () => ctx.rect(box.x, box.y, box.w, box.h));
    if (leader) {
      strokeTwice(ctx, mark, () => {
        ctx.moveTo(leader.from.x, leader.from.y);
        ctx.lineTo(leader.to.x, leader.to.y);
      });
    }
  }
  for (const mark of marks) drawLabel(ctx, mark);
}

/**
 * Pixel work for `createPluginHost({ compositor })`. All methods reject with
 * `ImageUnreadableError` when the asset is only a link or cannot be decoded.
 */
export function createImageCompositor(options: ImageCompositorOptions = {}): ImageCompositor {
  const { cropPadding = 0 } = options;
  return {
    async redact({ asset, masks, signal }) {
      return toPng(await drawRedacted(asset, masks, signal), signal);
    },
    async annotate({ asset, masks, items, signal }) {
      const surface = await drawRedacted(asset, masks, signal);
      drawMarks(surface.ctx, layoutMarks(items, surface.canvas));
      return toPng(surface, signal);
    },
    async crop({ asset, masks, region, signal }) {
      const source = await drawRedacted(asset, masks, signal);
      const rect = cropPixelRect(region, source.canvas, cropPadding);
      const target = createSurface(rect.w, rect.h);
      target.ctx.drawImage(source.canvas, -rect.x, -rect.y);
      return toPng(target, signal);
    },
  };
}
