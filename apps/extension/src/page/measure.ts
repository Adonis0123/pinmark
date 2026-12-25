import { measureViewport } from '@ua/browser';
import type { PageMetrics } from '../messaging/messages.js';
import { MAX_TITLE, MAX_URL } from '../messaging/messages.js';

export function measurePage(window: Window): PageMetrics {
  const { document } = window;
  return {
    viewport: measureViewport(document),
    dpr: window.devicePixelRatio,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    // Cut to what the message check accepts; some pages keep whole documents in the address.
    pageUrl: window.location.href.slice(0, MAX_URL),
    pageTitle: document.title.slice(0, MAX_TITLE),
  };
}

const FRAME_TIMEOUT_MS = 500;

/** Waits until a removed overlay is really off the screen. */
export function twoFrames(window: Window): Promise<void> {
  return new Promise((resolve) => {
    // A tab in the background gets no animation frames at all.
    const timer = window.setTimeout(resolve, FRAME_TIMEOUT_MS);
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => {
        window.clearTimeout(timer);
        resolve();
      }),
    );
  });
}
