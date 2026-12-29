import type {
  AnnotatorPlugin,
  DomEnrichment,
  EnvContext,
  ImageCompositor,
  MediaLayout,
  Rect,
} from '@ua/core';
import { computeRenderedMediaRect, ENV_CONTEXT_PLUGIN_ID, OBJECT_FITS } from '@ua/core';
import type { DomSnapshot } from '@ua/browser';
import {
  createImageCompositor,
  createIndexedDbStore,
  prepareDomSnapshot,
  readElementSource,
  resolveArrowEnds,
  resolveDomAt,
} from '@ua/browser';
import { fetchImageWithCors } from './browser-io.js';
import { collectEnvContext } from './env-context.js';
import { createPixelResolver, withLazyPixels } from './pixels.js';
import type { BuiltinPorts, DomHitPort } from './ports.js';
import type { PluginSettings, SkippedPlugin } from './registry.js';
import { createPlugins } from './registry.js';

/** Element that `@ua/ui` puts over the page. It must not answer hit tests for the page. */
const OVERLAY = 'pinmark-annotator';

function naturalSize(el: Element): { w: number; h: number } | undefined {
  // By property, not `instanceof`: elements of a same-origin iframe belong to another realm.
  const { naturalWidth, naturalHeight } = el as Partial<HTMLImageElement>;
  if (naturalWidth !== undefined) return { w: naturalWidth, h: naturalHeight ?? 0 };
  const { videoWidth, videoHeight } = el as Partial<HTMLVideoElement>;
  if (videoWidth !== undefined) return { w: videoWidth, h: videoHeight ?? 0 };
  if (el.localName === 'canvas') {
    const { width, height } = el as HTMLCanvasElement;
    return { w: width, h: height };
  }
  return undefined;
}

/** Where 0..100 percent of the picture lies in the viewport. Undefined without a visible size. */
export function measureSurfaceRect(el: Element): Rect | undefined {
  const rect = el.getBoundingClientRect();
  const css = getComputedStyle(el);
  const px = (name: string) => Number.parseFloat(css.getPropertyValue(name)) || 0;
  // Computed lengths ignore transforms while the rect includes them.
  const { offsetWidth = 0, offsetHeight = 0 } = el as Partial<HTMLElement>;
  const sx = offsetWidth > 0 ? rect.width / offsetWidth : 1;
  const sy = offsetHeight > 0 ? rect.height / offsetHeight : 1;
  const left = (px('border-left-width') + px('padding-left')) * sx;
  const top = (px('border-top-width') + px('padding-top')) * sy;
  const w = rect.width - left - (px('border-right-width') + px('padding-right')) * sx;
  const h = rect.height - top - (px('border-bottom-width') + px('padding-bottom')) * sy;
  if (!(w > 0 && h > 0)) return undefined;
  const contentBox = { x: rect.left + left, y: rect.top + top, w, h };
  const natural = naturalSize(el);
  // Not a media element: the host's own picture of an area covers its content box.
  if (!natural) return contentBox;
  if (!(natural.w > 0 && natural.h > 0)) return undefined;
  const position = css.getPropertyValue('object-position');
  const layout: MediaLayout = {
    contentBox,
    naturalW: natural.w * sx,
    naturalH: natural.h * sy,
    objectFit: OBJECT_FITS.find((name) => name === css.getPropertyValue('object-fit')) ?? 'fill',
    ...(position !== '' && { objectPosition: position }),
  };
  return computeRenderedMediaRect(layout);
}

function elementOf(target: unknown): Element | undefined {
  const isElement = (value: unknown): value is Element =>
    typeof value === 'object' && value !== null && (value as Node).nodeType === 1;
  if (isElement(target)) return target;
  if (typeof target !== 'object' || target === null || !('element' in target)) return undefined;
  return isElement(target.element) ? target.element : undefined;
}

/** `clip-path` ends hit testing for all content without restarting animations or moving focus. */
function withOverlaysClipped<T>(target: Element, run: () => T): T {
  const root = target.getRootNode() as Document | ShadowRoot;
  const overlays = new Set([
    ...target.ownerDocument.querySelectorAll<HTMLElement>(OVERLAY),
    ...root.querySelectorAll<HTMLElement>(OVERLAY),
  ]);
  for (const { style } of overlays) style.setProperty('clip-path', 'inset(100%)', 'important');
  try {
    return run();
  } finally {
    for (const { style } of overlays) style.removeProperty('clip-path');
  }
}

type Prepared = { snapshot: DomSnapshot; element: Element; surfaceRect: Rect | undefined };

/** DOM lookup for media that is shown on this very page, i.e. for the SDK. */
export function createDomHitPort(): DomHitPort {
  return {
    prepare(target): Prepared | undefined {
      const element = elementOf(target);
      if (!element) return undefined;
      return {
        snapshot: prepareDomSnapshot(element.ownerDocument),
        element,
        // Measured together with the snapshot: both have to describe the same scroll position.
        surfaceRect: measureSurfaceRect(element),
      };
    },
    async resolveAt(shape, { snapshot: prepared, includeSource, allowProdReact, signal }) {
      const { snapshot, element, surfaceRect } = (prepared ?? {}) as Partial<Prepared>;
      if (!snapshot || !element || !surfaceRect) {
        return { status: 'unavailable', reason: 'The picture had no visible position' };
      }
      const locateSource = includeSource
        ? (el: Element) =>
            readElementSource(el, allowProdReact === true ? { allowProdReact: true } : undefined)
        : undefined;
      return resolveDomAt(shape, snapshot, {
        surfaceRect,
        document: element.ownerDocument,
        withOverlayHidden: (run) => withOverlaysClipped(element, run),
        ...(locateSource && { locateSource }),
        signal,
      });
    },
    async resolveArrowEnds(shape, { snapshot: prepared, includeSource, allowProdReact, signal }) {
      const { snapshot, element, surfaceRect } = (prepared ?? {}) as Partial<Prepared>;
      if (!snapshot || !element || !surfaceRect) {
        const unavailable: DomEnrichment = {
          status: 'unavailable',
          reason: 'The picture had no visible position',
        };
        return { dom: unavailable, toDom: unavailable };
      }
      const locateSource = includeSource
        ? (el: Element) =>
            readElementSource(el, allowProdReact === true ? { allowProdReact: true } : undefined)
        : undefined;
      return resolveArrowEnds(shape, snapshot, {
        surfaceRect,
        document: element.ownerDocument,
        withOverlayHidden: (run) => withOverlaysClipped(element, run),
        ...(locateSource && { locateSource }),
        signal,
      });
    },
  };
}

export type BrowserSetupOptions = {
  /** Which plugins run, and their configuration. Default: the ones that are on by default. */
  settings?: PluginSettings;
  /** Replaces single parts, e.g. `clipboard` or `fetchImage`. */
  ports?: BuiltinPorts;
  /** IndexedDB database of `indexeddb-history`. Opened only when that plugin is switched on. */
  historyDb?: string;
};

export type BrowserSetup = {
  plugins: AnnotatorPlugin[];
  compositor: ImageCompositor;
  /** Fills the Environment section, also for a session without annotations. */
  environment: () => EnvContext | undefined;
  /** Plugins that `settings` asked for but that cannot run. */
  skipped: SkippedPlugin[];
};

/** Built-in plugins on the real browser: `createAnnotator({ ...createBrowserSetup() })`. */
export function createBrowserSetup(options: BrowserSetupOptions = {}): BrowserSetup {
  const { settings, historyDb = 'pinmark-history' } = options;
  const given = options.ports ?? {};
  // One resolver for plugins and compositor, otherwise a linked image is downloaded twice.
  const pixels =
    given.pixels ?? createPixelResolver(given.fetchImage ?? fetchImageWithCors, given.now);
  const collectEnv = given.collectEnv ?? (() => collectEnvContext());
  const ports: BuiltinPorts = {
    domHit: createDomHitPort(),
    sessionStore: createIndexedDbStore({ dbName: historyDb }),
    ...given,
    collectEnv,
    pixels,
  };
  const { plugins, skipped } = createPlugins('sdk', ports, settings);
  const hasEnvironment = plugins.some(({ id }) => id === ENV_CONTEXT_PLUGIN_ID);
  return {
    plugins,
    skipped,
    compositor: withLazyPixels(createImageCompositor(), pixels),
    environment: () => (hasEnvironment ? collectEnv() : undefined),
  };
}
