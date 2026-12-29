import type { Rect, SurfaceMeta, Wordings } from '@ua/core';
import { prepareDomSnapshot, recheckSnapshot } from '../dom/snapshot.js';
import type { DomSnapshot } from '../dom/snapshot.js';
import { rectOf } from '../dom/tree.js';
import { measureViewport } from '../dom/viewport.js';
import type { ViewportSize } from '../dom/viewport.js';
import type { ViewportCaptureOutput } from './display-media.js';

export type SnapdomResult =
  | {
      toCanvas?: () => Promise<HTMLCanvasElement>;
      toPng?: () => Promise<HTMLImageElement | Blob>;
      toBlob?: () => Promise<Blob>;
    }
  | HTMLCanvasElement
  | Blob;

export type SnapdomFn = (
  el: Element,
  options?: Record<string, unknown>,
) => Promise<SnapdomResult>;

export type SnapdomCaptureOptions = {
  snapdom: SnapdomFn;
  document?: Document;
  hideOverlay?: () => () => void;
  snapdomOptions?: Record<string, unknown>;
  signal?: AbortSignal;
};

type GapKind = 'video' | 'webgl' | 'iframe';
type GapRect = { kind: GapKind; rect: Rect };
type Canvas2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type DrawingSurface = {
  width: number;
  height: number;
  ctx: Canvas2D;
  toPng: () => Promise<Blob>;
};

const BLANK_SNAPSHOT_WORDINGS: Wordings = {
  en: 'Page snapshot rendered blank; try browser capture',
  zh: '页面重绘为空白，请改用浏览器截屏',
};

const INVALID_OUTPUT_WORDINGS: Wordings = {
  en: 'Page snapshot engine returned an unusable image',
  zh: '页面重绘引擎返回了无效图像',
};

const DRIFT_WARNING =
  'Page layout or scroll changed during capture; DOM positions may be stale.';

const WEBGL_CLASS_HINTS = [
  'mapboxgl-canvas',
  'maplibregl-canvas',
  'deckgl-canvas',
  'cesium-widget',
];

function bilingualError(
  wordings: Wordings,
  extras?: { code?: string; canRetry?: boolean; cause?: unknown },
): Error {
  const error = new Error(wordings.en, extras?.cause !== undefined ? { cause: extras.cause } : {});
  return Object.assign(error, {
    wordings,
    ...(extras?.code !== undefined && { code: extras.code }),
    ...(extras?.canRetry !== undefined && { canRetry: extras.canRetry }),
  });
}

function clipToViewport(rect: Rect, viewport: ViewportSize): Rect | null {
  const x = Math.max(0, rect.x);
  const y = Math.max(0, rect.y);
  const w = Math.min(viewport.w, rect.x + rect.w) - x;
  const h = Math.min(viewport.h, rect.y + rect.h) - y;
  return w >= 2 && h >= 2 ? { x, y, w, h } : null;
}

function isHiddenElement(el: Element, view: Window | null): boolean {
  try {
    const style = view?.getComputedStyle?.(el);
    if (!style) return false;
    return (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse' ||
      style.opacity === '0'
    );
  } catch {
    return false;
  }
}

function isCrossOriginIframe(iframe: Element, doc: Document): boolean {
  try {
    const frameDoc = (iframe as HTMLIFrameElement).contentDocument;
    if (frameDoc) return false;
  } catch {
    return true;
  }
  const src = iframe.getAttribute('src')?.trim();
  if (!src || src === 'about:blank') return false;
  try {
    const base = doc.location?.href || doc.baseURI || undefined;
    const parsed = base ? new URL(src, base) : new URL(src);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const pageOrigin = doc.location?.origin;
    if (!pageOrigin || pageOrigin === 'null') return true;
    return parsed.origin !== pageOrigin;
  } catch {
    return false;
  }
}

/**
 * Detects WebGL canvases purely from DOM metadata (never calls `getContext('webgl' | 'webgl2')`
 * so existing host contexts are untouched and no new WebGL contexts are allocated).
 */
function hasWebglMetadata(canvas: Element): boolean {
  if (canvas.hasAttribute('data-engine')) return true;
  if (canvas.hasAttribute('data-webgl') && canvas.getAttribute('data-webgl') !== 'false') {
    return true;
  }
  const renderer = canvas.getAttribute('data-renderer')?.toLowerCase() ?? '';
  const contextAttr = canvas.getAttribute('data-context')?.toLowerCase() ?? '';
  if (renderer.includes('webgl') || contextAttr.includes('webgl')) return true;
  for (const hint of WEBGL_CLASS_HINTS) {
    if (canvas.classList.contains(hint)) return true;
  }
  return false;
}

type DetectedElements = {
  gaps: GapRect[];
  candidateCanvases: Rect[];
};

function detectUncapturableGaps(doc: Document, viewport: ViewportSize): DetectedElements {
  const view = doc.defaultView;
  const gaps: GapRect[] = [];
  const candidateCanvases: Rect[] = [];

  const visit = (root: ParentNode) => {
    for (const el of root.children) {
      if (isHiddenElement(el, view)) continue;
      const tag = el.localName;
      if (tag === 'video' || tag === 'iframe' || tag === 'canvas') {
        const clipped = clipToViewport(rectOf(el), viewport);
        if (clipped) {
          if (tag === 'video') {
            gaps.push({ kind: 'video', rect: clipped });
          } else if (tag === 'iframe') {
            if (isCrossOriginIframe(el, doc)) gaps.push({ kind: 'iframe', rect: clipped });
          } else if (hasWebglMetadata(el)) {
            gaps.push({ kind: 'webgl', rect: clipped });
          } else {
            candidateCanvases.push(clipped);
          }
        }
      }
      if (el.shadowRoot) visit(el.shadowRoot);
      if (el.children.length > 0) visit(el);
    }
  };

  if (doc.documentElement) visit(doc.documentElement);
  return { gaps, candidateCanvases };
}

function isCanvasLike(value: unknown): value is HTMLCanvasElement | OffscreenCanvas {
  return (
    typeof value === 'object' &&
    value !== null &&
    'width' in value &&
    'height' in value &&
    typeof (value as { width: unknown }).width === 'number' &&
    typeof (value as { height: unknown }).height === 'number' &&
    'getContext' in value &&
    typeof (value as { getContext: unknown }).getContext === 'function'
  );
}

function isImageLike(value: unknown): value is HTMLImageElement {
  return (
    typeof value === 'object' &&
    value !== null &&
    'src' in value &&
    ('naturalWidth' in value || 'width' in value)
  );
}

type DecodedDrawable = {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup?: () => void;
};

async function decodeBlob(blob: Blob, doc: Document): Promise<DecodedDrawable> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => bitmap.close(),
    };
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = doc.createElement('img');
    img.src = url;
    if (typeof img.decode === 'function') {
      await img.decode();
    } else if (!img.complete) {
      await new Promise<void>((resolve, reject) => {
        const onLoad = () => {
          img.removeEventListener('error', onError);
          resolve();
        };
        const onError = () => {
          img.removeEventListener('load', onLoad);
          reject(new Error('Failed to decode snapshot image'));
        };
        img.addEventListener('load', onLoad, { once: true });
        img.addEventListener('error', onError, { once: true });
      });
    }
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function resolveDrawable(result: SnapdomResult, doc: Document): Promise<DecodedDrawable> {
  if (result instanceof Blob) {
    return decodeBlob(result, doc);
  }
  if (isCanvasLike(result)) {
    return { source: result, width: result.width, height: result.height };
  }
  if (result && typeof result === 'object') {
    if (typeof result.toCanvas === 'function') {
      const canvas = await result.toCanvas();
      if (isCanvasLike(canvas)) {
        return { source: canvas, width: canvas.width, height: canvas.height };
      }
    }
    if (typeof result.toBlob === 'function') {
      const blob = await result.toBlob();
      if (blob instanceof Blob) return decodeBlob(blob, doc);
    }
    if (typeof result.toPng === 'function') {
      const png = await result.toPng();
      if (png instanceof Blob) return decodeBlob(png, doc);
      if (isImageLike(png)) {
        if (!png.complete && typeof png.decode === 'function') {
          await png.decode();
        }
        return { source: png, width: png.naturalWidth || png.width, height: png.naturalHeight || png.height };
      }
    }
  }
  throw bilingualError(INVALID_OUTPUT_WORDINGS, { code: 'SNAPSHOT_INVALID', canRetry: true });
}

function createSurface(doc: Document, width: number, height: number): DrawingSurface {
  if (typeof OffscreenCanvas === 'function') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      return {
        width,
        height,
        ctx,
        toPng: () => canvas.convertToBlob({ type: 'image/png' }),
      };
    }
  }
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Canvas 2D context is not available');
  }
  return {
    width,
    height,
    ctx,
    toPng: () =>
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Failed to encode snapshot PNG'));
        }, 'image/png');
      }),
  };
}

function resolveViewportCrop(
  sourceW: number,
  sourceH: number,
  viewport: ViewportSize,
  doc: Document,
  scrollX: number,
  scrollY: number,
  dpr: number,
): { sx: number; sy: number; sw: number; sh: number; outW: number; outH: number } {
  const safeViewW = viewport.w > 0 ? viewport.w : sourceW / dpr;
  const safeViewH = viewport.h > 0 ? viewport.h : sourceH / dpr;
  const docW = Math.max(safeViewW, doc.documentElement?.scrollWidth ?? 0);
  const docH = Math.max(safeViewH, doc.documentElement?.scrollHeight ?? 0);
  const isScrollable = docW > safeViewW + 1 || docH > safeViewH + 1;

  if (!isScrollable) {
    return { sx: 0, sy: 0, sw: sourceW, sh: sourceH, outW: sourceW, outH: sourceH };
  }

  const viewScaleX = sourceW / safeViewW;
  const viewScaleY = sourceH / safeViewH;
  const docScaleX = sourceW / docW;
  const docScaleY = sourceH / docH;

  const viewRatioErr =
    Math.abs(viewScaleX - viewScaleY) / Math.max(viewScaleX, viewScaleY);
  const docRatioErr =
    Math.abs(docScaleX - docScaleY) / Math.max(docScaleX, docScaleY);

  let isFullDoc: boolean;
  if (Math.abs(docRatioErr - viewRatioErr) > 0.02) {
    isFullDoc = docRatioErr < viewRatioErr;
  } else {
    const docDprErr = Math.abs(docScaleX - dpr) + Math.abs(docScaleY - dpr);
    const viewDprErr = Math.abs(viewScaleX - dpr) + Math.abs(viewScaleY - dpr);
    isFullDoc = docDprErr < viewDprErr;
  }

  if (!isFullDoc) {
    return { sx: 0, sy: 0, sw: sourceW, sh: sourceH, outW: sourceW, outH: sourceH };
  }

  const sx = Math.max(0, Math.min(sourceW - 1, Math.round(scrollX * docScaleX)));
  const sy = Math.max(0, Math.min(sourceH - 1, Math.round(scrollY * docScaleY)));
  const sw = Math.max(1, Math.min(sourceW - sx, Math.round(safeViewW * docScaleX)));
  const sh = Math.max(1, Math.min(sourceH - sy, Math.round(safeViewH * docScaleY)));
  return { sx, sy, sw, sh, outW: sw, outH: sh };
}

/**
 * Samples an 8×8 grid over the rendered output. Returns `'transparent'` if every sample has
 * `alpha === 0`, `'uniform'` if all 64 samples have the exact same RGBA tuple, or `'varied'`.
 */
function inspectGridPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): 'transparent' | 'uniform' | 'varied' {
  const GRID = 8;
  let allTransparent = true;
  let allIdentical = true;
  let firstR = 0;
  let firstG = 0;
  let firstB = 0;
  let firstA = 0;
  let hasFirst = false;

  for (let gy = 0; gy < GRID; gy++) {
    const py = Math.min(height - 1, Math.floor(((gy + 0.5) / GRID) * height));
    for (let gx = 0; gx < GRID; gx++) {
      const px = Math.min(width - 1, Math.floor(((gx + 0.5) / GRID) * width));
      const idx = (py * width + px) * 4;
      const r = data[idx] ?? 0;
      const g = data[idx + 1] ?? 0;
      const b = data[idx + 2] ?? 0;
      const a = data[idx + 3] ?? 0;
      if (a !== 0) allTransparent = false;
      if (!hasFirst) {
        firstR = r;
        firstG = g;
        firstB = b;
        firstA = a;
        hasFirst = true;
      } else if (r !== firstR || g !== firstG || b !== firstB || a !== firstA) {
        allIdentical = false;
      }
    }
  }

  if (allTransparent) return 'transparent';
  return allIdentical ? 'uniform' : 'varied';
}

/** Checks whether a candidate `<canvas>` region captured as 100% transparent (unpreserved WebGL / tainted). */
function isRegionTransparent(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  rect: Rect,
  scaleX: number,
  scaleY: number,
): boolean {
  const bx = Math.max(0, Math.floor(rect.x * scaleX));
  const by = Math.max(0, Math.floor(rect.y * scaleY));
  const bw = Math.min(width - bx, Math.ceil(rect.w * scaleX));
  const bh = Math.min(height - by, Math.ceil(rect.h * scaleY));
  if (bw <= 0 || bh <= 0) return false;
  const GRID = 4;
  for (let gy = 0; gy < GRID; gy++) {
    const py = Math.min(height - 1, by + Math.floor(((gy + 0.5) / GRID) * bh));
    for (let gx = 0; gx < GRID; gx++) {
      const px = Math.min(width - 1, bx + Math.floor(((gx + 0.5) / GRID) * bw));
      const a = data[(py * width + px) * 4 + 3] ?? 0;
      if (a !== 0) return false;
    }
  }
  return true;
}

function drawGapHatching(
  ctx: Canvas2D,
  gaps: readonly GapRect[],
  scaleX: number,
  scaleY: number,
): void {
  const scale = Math.max(1, Math.min(scaleX, scaleY));
  for (const gap of gaps) {
    const bx = gap.rect.x * scaleX;
    const by = gap.rect.y * scaleY;
    const bw = gap.rect.w * scaleX;
    const bh = gap.rect.h * scaleY;
    if (bw < 2 || bh < 2) continue;

    ctx.save();
    ctx.beginPath();
    ctx.rect(bx, by, bw, bh);
    ctx.clip();

    ctx.fillStyle = 'rgba(15, 23, 42, 0.08)';
    ctx.fillRect(bx, by, bw, bh);

    ctx.strokeStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.lineWidth = Math.max(1, scale);
    const step = Math.max(8, Math.round(12 * scale));
    ctx.beginPath();
    for (let offset = -bh; offset < bw + bh; offset += step) {
      ctx.moveTo(bx + offset, by);
      ctx.lineTo(bx + offset - bh, by + bh);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
    ctx.strokeRect(bx + 0.5, by + 0.5, Math.max(0, bw - 1), Math.max(0, bh - 1));

    const fontSize = Math.max(10, Math.round(11 * scale));
    ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
    const padX = Math.round(6 * scale);
    const padY = Math.round(3 * scale);
    const textWidth = ctx.measureText(gap.kind).width || gap.kind.length * fontSize * 0.6;
    const pillW = Math.min(bw - 4 * scale, textWidth + padX * 2);
    const pillH = fontSize + padY * 2;
    const margin = Math.round(6 * scale);

    if (pillW > 0 && pillH <= bh) {
      const pillX = bx + margin;
      const pillY = by + margin;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
      if ('roundRect' in ctx && typeof ctx.roundRect === 'function') {
        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillW, pillH, Math.round(4 * scale));
        ctx.fill();
      } else {
        ctx.fillRect(pillX, pillY, pillW, pillH);
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(gap.kind, pillX + padX, pillY + pillH / 2);
    }

    ctx.restore();
  }
}

function hasVisibleDomContent(snapshot: DomSnapshot): boolean {
  return snapshot.nodes.some((n) => n.details !== undefined && n.tag !== 'html' && n.tag !== 'body');
}

/**
 * Captures the current viewport using a caller-injected `snapdom`-compatible DOM snapshot engine.
 * Zero static dependency: validates against blank renders, hatches uncapturable regions (`video`,
 * `webgl`, cross-origin `iframe`), and checks DOM drift.
 */
export async function captureSnapdomViewport(
  options: SnapdomCaptureOptions,
): Promise<ViewportCaptureOutput> {
  const { snapdom, snapdomOptions, hideOverlay, signal } = options;
  signal?.throwIfAborted();

  const doc = options.document ?? document;
  const view = doc.defaultView;
  const root = doc.documentElement;
  if (!root) {
    throw bilingualError(INVALID_OUTPUT_WORDINGS, { code: 'SNAPSHOT_NO_DOCUMENT', canRetry: false });
  }

  let restoreOverlay: (() => void) | undefined;
  let cleanupDrawable: (() => void) | undefined;

  try {
    restoreOverlay = hideOverlay?.();
    const before = prepareDomSnapshot(doc);
    const viewport = measureViewport(doc);
    const scrollX = view?.scrollX ?? 0;
    const scrollY = view?.scrollY ?? 0;
    const dpr = view?.devicePixelRatio || 1;
    const detected = detectUncapturableGaps(doc, viewport);

    const rawResult = await snapdom(root, snapdomOptions);
    signal?.throwIfAborted();

    const drawable = await resolveDrawable(rawResult, doc);
    cleanupDrawable = drawable.cleanup;
    signal?.throwIfAborted();

    if (!(drawable.width > 0 && drawable.height > 0)) {
      throw bilingualError(INVALID_OUTPUT_WORDINGS, { code: 'SNAPSHOT_INVALID', canRetry: true });
    }

    const { sx, sy, sw, sh, outW, outH } = resolveViewportCrop(
      drawable.width,
      drawable.height,
      viewport,
      doc,
      scrollX,
      scrollY,
      dpr,
    );

    const surface = createSurface(doc, outW, outH);
    surface.ctx.drawImage(drawable.source, sx, sy, sw, sh, 0, 0, outW, outH);

    const imageData = surface.ctx.getImageData(0, 0, outW, outH);
    const pixelState = inspectGridPixels(imageData.data, outW, outH);
    if (pixelState === 'transparent' || (pixelState === 'uniform' && hasVisibleDomContent(before))) {
      throw bilingualError(BLANK_SNAPSHOT_WORDINGS, { code: 'SNAPSHOT_BLANK', canRetry: true });
    }

    const safeViewW = viewport.w > 0 ? viewport.w : outW / dpr;
    const safeViewH = viewport.h > 0 ? viewport.h : outH / dpr;
    const scaleX = outW / safeViewW;
    const scaleY = outH / safeViewH;

    const allGaps: GapRect[] = [...detected.gaps];
    for (const rect of detected.candidateCanvases) {
      if (isRegionTransparent(imageData.data, outW, outH, rect, scaleX, scaleY)) {
        allGaps.push({ kind: 'webgl', rect });
      }
    }

    if (allGaps.length > 0) {
      drawGapHatching(surface.ctx, allGaps, scaleX, scaleY);
    }

    const blob = await surface.toPng();
    signal?.throwIfAborted();

    const snapshot = recheckSnapshot(before, { document: doc });
    const warnings = snapshot.stale ? [DRIFT_WARNING] : [];

    const meta: Extract<SurfaceMeta, { kind: 'viewport' }> = {
      kind: 'viewport',
      pageUrl: doc.location?.href ?? view?.location?.href ?? '',
      pageTitle: doc.title ?? '',
      geometry: {
        bitmapW: outW,
        bitmapH: outH,
        cssRect: { x: 0, y: 0, w: safeViewW, h: safeViewH },
      },
      dpr,
      scrollX,
      scrollY,
    };

    return { blob, surface: meta, snapshot, warnings };
  } finally {
    if (cleanupDrawable) {
      try {
        cleanupDrawable();
      } catch {
        // Best-effort resource cleanup.
      }
    }
    if (restoreOverlay) {
      try {
        restoreOverlay();
      } catch {
        // Best-effort overlay restore.
      }
    }
  }
}
