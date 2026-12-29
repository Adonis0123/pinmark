import type { DomSnapshot, SnapdomFn } from '@ua/browser';
import { captureSnapdomViewport, measureViewport, prepareDomSnapshot } from '@ua/browser';
import type { AnnotationFrame, CapturePlugin, CaptureResult, Rect, SurfaceMeta } from '@ua/core';
import { defaultIdGen } from '@ua/core';
import { EMPTY_SCHEMA } from './config-schema.js';
import { definePluginMeta, named, pluginBase } from './meta.js';
import {
  buildPageFrame,
  createPageDomResolver,
  hideDocOverlays,
  unwrapPageTarget,
  withDocOverlaysClipped,
} from './page-capture-shared.js';
import type { BuiltinPorts } from './ports.js';
import { isPageTarget } from './ports.js';

export const pageScreenshotSnapdomMeta = definePluginMeta({
  id: 'page-screenshot-snapdom',
  kind: 'capture',
  ...named(
    { en: 'Page capture (DOM snapshot)', zh: '网页截屏（重绘 DOM）' },
    {
      en: 'Captures the current viewport with an injected DOM snapshot engine, supporting instant live annotation.',
      zh: '嵌入式 SDK 用：通过外部注入的 DOM 重绘引擎截屏，支持免等待实时标注。',
    },
  ),
  supports: ['sdk'],
  capabilities: ['read:dom', 'read:clean-image'],
  defaultEnabled: false,
  status: 'ready',
  configSchema: EMPTY_SCHEMA,
});

export type SnapdomPluginOptions = Pick<BuiltinPorts, 'hideOverlay'> & {
  snapdom: SnapdomFn;
  snapdomOptions?: Record<string, unknown>;
  allowProdReact?: boolean;
  locateSource?: (element: Element) => unknown;
};

/** Valid 1x1 transparent RGBA PNG used for the immediate live-annotation placeholder frame. */
const TRANSPARENT_1X1_PNG = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
  0, 31, 21, 196, 137, 0, 0, 0, 11, 73, 68, 65, 84, 120, 156, 99, 96, 0, 2, 0, 0, 5, 0, 1, 122, 94,
  171, 63, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

function acceptsTarget(target: unknown): boolean {
  if (!isPageTarget(target)) return false;
  if ('nodeType' in target && target.nodeType === 9) return true;
  const engine = (target as { engine?: 'display-media' | 'snapdom' }).engine;
  return engine === undefined || engine === 'snapdom';
}

function buildLivePlaceholderFrame(
  frameId: string,
  doc: Document,
  snapshot: DomSnapshot,
): AnnotationFrame {
  const view = doc.defaultView;
  const viewport = measureViewport(doc);
  const dpr = view?.devicePixelRatio && view.devicePixelRatio > 0 ? view.devicePixelRatio : 1;
  const cssW = viewport.w > 0 ? viewport.w : 1;
  const cssH = viewport.h > 0 ? viewport.h : 1;
  const surface: Extract<SurfaceMeta, { kind: 'viewport' }> = {
    kind: 'viewport',
    pageUrl: doc.location?.href ?? view?.location?.href ?? '',
    pageTitle: doc.title ?? '',
    geometry: {
      bitmapW: Math.max(1, Math.round(cssW * dpr)),
      bitmapH: Math.max(1, Math.round(cssH * dpr)),
      cssRect: { x: 0, y: 0, w: cssW, h: cssH },
    },
    dpr,
    scrollX: view?.scrollX ?? 0,
    scrollY: view?.scrollY ?? 0,
  };
  return {
    id: frameId,
    surface,
    asset: {
      kind: 'blob',
      blob: new Blob([TRANSPARENT_1X1_PNG], { type: 'image/png' }),
      mime: 'image/png',
      source: 'browser-screenshot',
    },
    redactionMasks: [...snapshot.sensitiveRects],
    uninspectableRects: [...snapshot.uninspectableRects],
  };
}

export function createSnapdomCapture(
  options: SnapdomPluginOptions,
): CapturePlugin & { readonly id: 'page-screenshot-snapdom' } {
  return {
    ...pluginBase(pageScreenshotSnapdomMeta),
    kind: 'capture',
    canCapture: acceptsTarget,
    async capture(target, signal) {
      if (!acceptsTarget(target)) {
        throw new Error('Expected a page target for snapdom capture');
      }
      const parsed = unwrapPageTarget(target);
      if (!parsed) {
        throw new Error('No document available for snapdom capture');
      }
      signal.throwIfAborted();
      const { document: doc, live } = parsed;
      const hideOverlay = options.hideOverlay ?? (() => hideDocOverlays(doc));
      const frameId = defaultIdGen();

      if (live) {
        const liveSnapshot = withDocOverlaysClipped(doc, () => prepareDomSnapshot(doc));
        const placeholderFrame = buildLivePlaceholderFrame(frameId, doc, liveSnapshot);
        let activeSnapshot: DomSnapshot = liveSnapshot;
        let activeSurfaceRect: Rect = (
          placeholderFrame.surface as Extract<SurfaceMeta, { kind: 'viewport' }>
        ).geometry.cssRect;
        const resolveDom = createPageDomResolver(
          doc,
          () => activeSnapshot,
          () => activeSurfaceRect,
          options,
        );
        const pendingFrame: Promise<CaptureResult> = captureSnapdomViewport({
          snapdom: options.snapdom,
          document: doc,
          hideOverlay,
          ...(options.snapdomOptions && { snapdomOptions: options.snapdomOptions }),
          signal,
        }).then((captured) => {
          activeSnapshot = captured.snapshot;
          activeSurfaceRect = captured.surface.geometry.cssRect;
          return {
            frame: buildPageFrame(frameId, captured),
            runtimeCapabilities: { resolveDomAt: resolveDom },
          };
        });
        return {
          frame: placeholderFrame,
          pendingFrame,
          runtimeCapabilities: { resolveDomAt: resolveDom },
        };
      }

      const captured = await captureSnapdomViewport({
        snapdom: options.snapdom,
        document: doc,
        hideOverlay,
        ...(options.snapdomOptions && { snapdomOptions: options.snapdomOptions }),
        signal,
      });
      const frame = buildPageFrame(frameId, captured);
      const resolveDom = createPageDomResolver(
        doc,
        () => captured.snapshot,
        () => captured.surface.geometry.cssRect,
        options,
      );
      return {
        frame,
        runtimeCapabilities: { resolveDomAt: resolveDom },
      };
    },
  };
}
