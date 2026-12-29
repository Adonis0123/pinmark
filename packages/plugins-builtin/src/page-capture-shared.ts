import type { DomSnapshot, ViewportCaptureOutput } from '@ua/browser';
import { readElementSource, resolveDomAt } from '@ua/browser';
import type { AnnotationFrame, AnnotationShape, DomEnrichment, Rect } from '@ua/core';
import type { PageTarget } from './ports.js';
import { isPageTarget } from './ports.js';

const OVERLAY_SELECTOR = 'pinmark-annotator';

export type UnwrappedPageTarget = {
  document: Document;
  engine?: 'display-media' | 'snapdom';
  live: boolean;
};

/** Validates and unwraps a `PageTarget` into its concrete document and options. */
export function unwrapPageTarget(target: unknown): UnwrappedPageTarget | undefined {
  if (!isPageTarget(target)) return undefined;
  if ('nodeType' in target && target.nodeType === 9) {
    return { document: target, live: false };
  }
  const obj = target as Exclude<PageTarget, Document>;
  const doc = obj.document ?? (typeof document !== 'undefined' ? document : undefined);
  if (!doc) return undefined;
  return {
    document: doc,
    ...(obj.engine !== undefined && { engine: obj.engine }),
    live: obj.live === true,
  };
}

/**
 * Hides annotator overlays visually without collapsing layout or moving focus, returning a
 * restore callback that puts previous inline styles back.
 */
export function hideDocOverlays(doc: Document): () => void {
  const overlays = [...doc.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)];
  const saved = overlays.map((el) => ({
    el,
    opacity: el.style.getPropertyValue('opacity'),
    opacityPriority: el.style.getPropertyPriority('opacity'),
    pointerEvents: el.style.getPropertyValue('pointer-events'),
    pointerEventsPriority: el.style.getPropertyPriority('pointer-events'),
  }));
  for (const { el } of saved) {
    el.style.setProperty('opacity', '0', 'important');
    el.style.setProperty('pointer-events', 'none', 'important');
  }
  return () => {
    for (const item of saved) {
      if (item.opacity === '') item.el.style.removeProperty('opacity');
      else item.el.style.setProperty('opacity', item.opacity, item.opacityPriority);
      if (item.pointerEvents === '') item.el.style.removeProperty('pointer-events');
      else {
        item.el.style.setProperty(
          'pointer-events',
          item.pointerEvents,
          item.pointerEventsPriority,
        );
      }
    }
  };
}

/** Clips annotator overlays out of DOM hit testing without moving focus or restarting animations. */
export function withDocOverlaysClipped<T>(doc: Document, run: () => T): T {
  const overlays = [...doc.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)];
  const saved = overlays.map((el) => ({
    el,
    clipPath: el.style.getPropertyValue('clip-path'),
    priority: el.style.getPropertyPriority('clip-path'),
  }));
  for (const { el } of saved) {
    el.style.setProperty('clip-path', 'inset(100%)', 'important');
  }
  try {
    return run();
  } finally {
    for (const item of saved) {
      if (item.clipPath === '') item.el.style.removeProperty('clip-path');
      else item.el.style.setProperty('clip-path', item.clipPath, item.priority);
    }
  }
}

export function buildPageFrame(frameId: string, captured: ViewportCaptureOutput): AnnotationFrame {
  return {
    id: frameId,
    surface: captured.surface,
    asset: {
      kind: 'blob',
      blob: captured.blob,
      mime: captured.blob.type || 'image/png',
      source: 'browser-screenshot',
    },
    redactionMasks: [...captured.snapshot.sensitiveRects],
    uninspectableRects: [...captured.snapshot.uninspectableRects],
  };
}

export function createPageDomResolver(
  doc: Document,
  getSnapshot: () => DomSnapshot,
  getSurfaceRect: () => Rect,
  options: { allowProdReact?: boolean; locateSource?: (element: Element) => unknown },
): (shape: AnnotationShape, signal: AbortSignal) => Promise<DomEnrichment> {
  const locateSource =
    options.locateSource ??
    ((element: Element) =>
      readElementSource(
        element,
        options.allowProdReact === true ? { allowProdReact: true } : undefined,
      ));
  return (shape, signal) =>
    resolveDomAt(shape, getSnapshot(), {
      surfaceRect: getSurfaceRect(),
      document: doc,
      withOverlayHidden: (run) => withDocOverlaysClipped(doc, run),
      locateSource,
      signal,
    });
}
