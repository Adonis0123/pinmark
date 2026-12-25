import { MAX_ATTRIBUTE, MAX_TEXT } from '@ua/browser';
import type { AnnotationShape, BBoxPct, DomEnrichment, EnvContext } from '@ua/core';
import { assertBBoxPct } from '@ua/core';
import type { Guard, Guarded } from './guards.js';
import {
  dictionary,
  either,
  exact,
  finite,
  list,
  literal,
  matching,
  positive,
  text,
  where,
} from './guards.js';

/**
 * Every message between the canvas frame, the service worker and the page agent. JSON only: no
 * blobs, and nothing travels through the page itself.
 */

export const MAX_URL = 8192;
export const MAX_TITLE = 1024;
export const MAX_SENSITIVE_RECTS = 200;
export const MAX_UNINSPECTABLE_RECTS = 50;

export const isCaptureId = matching(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const pct = finite(0, 100);

const isBBox: Guard<BBoxPct> = where(exact({ x: pct, y: pct, w: pct, h: pct }), (box) => {
  try {
    assertBBoxPct(box);
    return true;
  } catch {
    return false;
  }
});

const isShape: Guard<AnnotationShape> = either(
  exact({ kind: literal('pin'), pointPct: exact({ x: pct, y: pct }) }),
  exact({ kind: literal('box'), bboxPct: isBBox }),
);

const isSource = exact(
  {
    framework: literal('react', 'vue', 'svelte', 'solid', 'preact'),
    componentStack: list(text(200), 50),
  },
  { relativeFilePath: text(500), line: finite(0), column: finite(0) },
);

/** Built from page content, so every field has a type and a limit. */
export const isDomEnrichment: Guard<DomEnrichment> = either(
  exact({
    status: literal('matched'),
    capturedAt: finite(),
    matches: list(
      exact(
        {
          tagName: text(100, 1),
          cssSelector: text(2000),
          confidence: literal('high', 'low', 'stale'),
        },
        {
          testId: text(MAX_ATTRIBUTE),
          role: text(MAX_ATTRIBUTE),
          ariaLabel: text(MAX_ATTRIBUTE),
          textSnippet: text(MAX_TEXT),
          computedStyles: dictionary(text(500), 20, 60),
          source: isSource,
        },
      ),
      10,
    ),
  }),
  exact({ status: literal('cross_origin_iframe') }, { iframeHost: text(300) }),
  exact(
    { status: literal('detached') },
    { fallbackSelector: text(2000), fallbackTag: text(100) },
  ),
  exact({ status: literal('unavailable') }, { reason: text(300) }),
);

const size = exact({ w: positive, h: positive });

const isEnvironment: Guard<EnvContext> = exact(
  {
    browser: exact({ name: text(100), version: text(100) }),
    os: exact({ name: text(100), platform: text(100) }, { version: text(100) }),
    language: text(100),
    timeZone: text(100),
    viewport: size,
    screen: size,
    dpr: positive,
    url: text(MAX_URL),
    title: text(MAX_TITLE),
  },
  { pageZoom: positive },
);

const isPageMetrics = exact({
  /** Fractional viewport size including the scrollbar. */
  viewport: size,
  dpr: positive,
  scrollX: finite(),
  scrollY: finite(),
  pageUrl: text(MAX_URL),
  pageTitle: text(MAX_TITLE),
});
export type PageMetrics = Guarded<typeof isPageMetrics>;

const isSurface = exact({
  kind: literal('viewport'),
  pageUrl: text(MAX_URL),
  pageTitle: text(MAX_TITLE),
  geometry: exact({
    bitmapW: positive,
    bitmapH: positive,
    cssRect: exact({ x: finite(), y: finite(), w: positive, h: positive }),
  }),
  dpr: positive,
  scrollX: finite(),
  scrollY: finite(),
});
export type ViewportSurface = Guarded<typeof isSurface>;

const masks = list(isBBox, MAX_SENSITIVE_RECTS);
/** Areas nobody could search for sensitive fields. They end in a warning, not in a mask. */
const unchecked = list(isBBox, MAX_UNINSPECTABLE_RECTS);

/** Canvas frame to service worker. */
export const isCanvasRequest = either(
  exact({ type: literal('claim-capture'), captureId: isCaptureId }),
  exact({ type: literal('resolve-dom'), captureId: isCaptureId, shape: isShape }),
  exact({ type: literal('fetch-image'), captureId: isCaptureId, url: text(MAX_URL, 1) }),
  exact({ type: literal('close-canvas'), captureId: isCaptureId }),
);
export type CanvasRequest = Guarded<typeof isCanvasRequest>;

export const NOTICE_CODES = [
  'pinch-zoom',
  'page-changed',
  'scan-failed',
  'capture-failed',
  'canvas-failed',
  'dialog-closed',
] as const;
export type NoticeCode = (typeof NOTICE_CODES)[number];

/** Service worker to page agent. */
export const isPageRequest = either(
  exact({ type: literal('prepare-capture'), captureId: isCaptureId }),
  exact({ type: literal('mount-canvas'), captureId: isCaptureId }),
  exact({ type: literal('canvas-claimed'), captureId: isCaptureId }),
  exact({ type: literal('recheck-capture'), captureId: isCaptureId }),
  exact(
    { type: literal('resolve-dom-at'), captureId: isCaptureId, shape: isShape },
    /** One-time value to mark the found element with; present when source lookup is on. */
    { sourceMark: isCaptureId },
  ),
  exact({ type: literal('clear-source-mark'), captureId: isCaptureId, sourceMark: isCaptureId }),
  exact({ type: literal('unmount-canvas'), captureId: isCaptureId }),
  exact({ type: literal('show-notice'), code: literal(...NOTICE_CODES) }),
);
export type PageRequest = Guarded<typeof isPageRequest>;

export type Failure = { ok: false; error: string };
export const failure = (error: string): Failure => ({ ok: false, error });
export const isFailure: Guard<Failure> = exact({ ok: literal(false), error: text(64, 1) });

const ok = literal(true);
export const isDone = exact({ ok });
export const isPageReport = exact(
  { ok, metrics: isPageMetrics, sensitiveRects: masks },
  { environment: isEnvironment },
);
export type PageReport = Guarded<typeof isPageReport>;
export const isRecheckReply = exact({ ok, sensitiveRects: masks }, { uninspectableRects: unchecked });
export const isDomReply = exact({ ok, dom: isDomEnrichment });
export const isImageReply = exact({ ok, imageId: isCaptureId });
export const isClaimReply = exact(
  { ok, surface: isSurface, sensitiveRects: masks },
  { uninspectableRects: unchecked, environment: isEnvironment },
);
export type ClaimReply = Guarded<typeof isClaimReply>;
