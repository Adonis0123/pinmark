import { collectEnvContext } from '@ua/plugins-builtin';
import type { Failure, PageReport, PageRequest } from '../messaging/messages.js';
import {
  failure,
  isPageRequest,
  MAX_SENSITIVE_RECTS,
  MAX_TITLE,
  MAX_UNINSPECTABLE_RECTS,
  MAX_URL,
} from '../messaging/messages.js';
import type { PageDomPort } from '../ports.js';
import type { LanguageOption } from '../strings.js';
import { stringsFor } from '../strings.js';
import { measurePage, twoFrames } from './measure.js';
import { createNotice } from './notice.js';
import { removeOverlays, showOnTop } from './overlay.js';
import { mergeRects } from './rects.js';
import { markForSource } from './source-bridge.js';

/** Longer than a slow start of the canvas, short enough not to trap the user behind it. */
export const CLAIM_TIMEOUT_MS = 10_000;

type Overlay = {
  captureId: string;
  host: HTMLElement;
  frame: HTMLIFrameElement;
  watchdog: ReturnType<typeof setTimeout>;
};

export type PageAgentDeps = {
  window: Window;
  dom: PageDomPort;
  /** Address of the canvas page inside the extension. */
  canvasUrl: (captureId: string) => string;
  /** What the notices speak. Default: `auto`. */
  language?: LanguageOption;
};

/** Runs in the isolated world of the page. Shows the canvas frame but never sees the pixels. */
export function createPageAgent({ window, dom, canvasUrl, language }: PageAgentDeps) {
  const { document } = window;
  const notice = createNotice(document, stringsFor(language));
  let overlay: Overlay | undefined;
  let prepared: { captureId: string; snapshot: unknown } | undefined;
  const marks = new Map<string, () => void>();

  function unmount(): void {
    if (!overlay) return;
    clearTimeout(overlay.watchdog);
    overlay.host.remove();
    overlay = undefined;
  }

  async function prepare(captureId: string): Promise<PageReport | Failure> {
    if (overlay) {
      overlay.frame.focus();
      return failure('already-open');
    }
    notice.hide();
    removeOverlays(document);
    const scale = window.visualViewport?.scale ?? 1;
    if (Math.abs(scale - 1) > 0.001) return failure('pinch-zoom');
    await twoFrames(window);

    const metrics = measurePage(window);
    let scan: ReturnType<PageDomPort['prepare']>;
    try {
      scan = dom.prepare();
    } catch {
      return failure('scan-failed');
    }
    prepared = { captureId, snapshot: scan.snapshot };
    const environment = collectEnvContext();
    return {
      ok: true,
      metrics,
      sensitiveRects: mergeRects(scan.sensitiveRects, MAX_SENSITIVE_RECTS),
      ...(environment && {
        environment: {
          ...environment,
          url: environment.url.slice(0, MAX_URL),
          title: environment.title.slice(0, MAX_TITLE),
        },
      }),
    };
  }

  function recheck(captureId: string): object {
    if (prepared?.captureId !== captureId) return failure('not-prepared');
    try {
      const { snapshot, sensitiveRects, uninspectableRects } = dom.recheck(prepared.snapshot);
      prepared.snapshot = snapshot;
      return {
        ok: true,
        sensitiveRects: mergeRects(sensitiveRects, MAX_SENSITIVE_RECTS),
        uninspectableRects: mergeRects(uninspectableRects, MAX_UNINSPECTABLE_RECTS),
      };
    } catch {
      return failure('scan-failed');
    }
  }

  function mount(captureId: string): { ok: true } | Failure {
    if (overlay || prepared?.captureId !== captureId) return failure('not-prepared');
    const { host, root, modal } = showOnTop(document, { fullScreen: true });
    const frame = document.createElement('iframe');
    frame.src = canvasUrl(captureId);
    frame.title = 'pinmark';
    // Clipboard access is off by default in frames of another origin.
    frame.allow = 'clipboard-write';
    frame.style.cssText = 'width:100%;height:100%;border:0;display:block';
    frame.addEventListener('load', () => frame.focus());
    root.append(frame);
    // Script-based focus traps listen here and would pull the focus back out of the canvas.
    for (const type of ['focusin', 'focusout']) {
      host.addEventListener(type, (event) => event.stopPropagation());
    }
    const mounted: Overlay = {
      captureId,
      host,
      frame,
      watchdog: setTimeout(() => {
        unmount();
        notice.show('canvas-failed');
      }, CLAIM_TIMEOUT_MS),
    };
    overlay = mounted;
    modal?.addEventListener(
      'close',
      () => {
        if (overlay !== mounted) return;
        unmount();
        notice.show('dialog-closed');
      },
      { once: true },
    );
    return { ok: true };
  }

  function withOverlayHidden<T>(run: () => T): T {
    const { style } = overlay?.host ?? {};
    const restore = () => style?.setProperty('pointer-events', 'auto', 'important');
    style?.setProperty('pointer-events', 'none', 'important');
    let result: T;
    try {
      result = run();
    } catch (error) {
      restore();
      throw error;
    }
    if (result instanceof Promise) return result.finally(restore) as T;
    restore();
    return result;
  }

  async function answer(request: PageRequest): Promise<object> {
    if (request.type === 'show-notice') {
      notice.show(request.code);
      return { ok: true };
    }
    const { captureId } = request;
    if (request.type === 'clear-source-mark') {
      marks.get(request.sourceMark)?.();
      marks.delete(request.sourceMark);
      return { ok: true };
    }
    if (request.type === 'prepare-capture') return prepare(captureId);
    if (request.type === 'recheck-capture') return recheck(captureId);
    if (request.type === 'mount-canvas') return mount(captureId);
    if (overlay?.captureId !== captureId) return failure('not-open');
    switch (request.type) {
      case 'canvas-claimed':
        clearTimeout(overlay.watchdog);
        return { ok: true };
      case 'unmount-canvas':
        unmount();
        return { ok: true };
      case 'resolve-dom-at': {
        const { shape, sourceMark } = request;
        const found = await dom.resolveAt(shape, {
          snapshot: prepared?.snapshot,
          withOverlayHidden,
          ...(sourceMark !== undefined && {
            // Only the page's world can read the source. The service worker adds it afterwards.
            locateSource: (element: Element) => {
              marks.set(sourceMark, markForSource(element, sourceMark));
              return undefined;
            },
          }),
        });
        return { ok: true, dom: found };
      }
    }
  }

  return {
    async handle(message: unknown): Promise<object> {
      if (!isPageRequest(message)) return failure('bad-message');
      try {
        return await answer(message);
      } catch {
        return failure('internal');
      }
    },
  };
}
