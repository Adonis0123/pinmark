import type { Point, Rect } from '@ua/core';
import { h, setAttr } from './dom.js';

/** Structural target contract compatible with `@ua/browser`'s `MagneticTarget`. */
export type HoverTarget = {
  rect: Rect;
  tagName: string;
  label?: string;
  edgeMidpoints?: readonly [Point, Point, Point, Point];
  element?: Element;
};

export type HoverHighlightOptions<T extends HoverTarget = HoverTarget> = {
  resolveTarget(point: Point): T | null;
  signal: AbortSignal;
  /** Event target to observe for pointer moves. Default: `window`. */
  listenTarget?: EventTarget;
  /** Origin of the shadow host when mounted outside `(0, 0)`. */
  getOrigin?: () => Point;
  /** Optional guard to pause highlighting while dragging or editing. */
  isActive?: () => boolean;
};

export type HoverHighlight<T extends HoverTarget = HoverTarget> = {
  el: HTMLElement;
  /** Last resolved hover target, or `null` when hidden or bypassed with `Alt`. */
  currentTarget(): T | null;
  setEnabled(enabled: boolean): void;
  clear(): void;
  destroy(): void;
};

/**
 * rAF-throttled Shadow DOM hover outline + compact tag/size pill for magnetic snapping.
 * Holding `Alt` bypasses snapping and hides the outline immediately for freehand placement.
 */
export function createHoverHighlight<T extends HoverTarget = HoverTarget>(
  options: HoverHighlightOptions<T>,
): HoverHighlight<T> {
  const life = new AbortController();
  const { signal } = life;
  const listenTarget = options.listenTarget ?? window;

  const pill = h('span', { class: 'hover-pill' });
  const el = h('div', { class: 'hover-highlight', hidden: true, 'aria-hidden': 'true' }, pill);

  let enabled = true;
  let altDown = false;
  let lastPoint: Point | null = null;
  let current: T | null = null;
  let rafId = 0;

  function cancelFrame(): void {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function clear(): void {
    current = null;
    el.hidden = true;
  }

  function canHighlight(): boolean {
    return !signal.aborted && enabled && !altDown && (!options.isActive || options.isActive());
  }

  function flush(): void {
    rafId = 0;
    if (!canHighlight() || !lastPoint) {
      clear();
      return;
    }
    const hit = options.resolveTarget(lastPoint);
    if (!hit || hit.rect.w <= 0 || hit.rect.h <= 0) {
      clear();
      return;
    }
    current = hit;
    const origin = options.getOrigin?.() ?? { x: 0, y: 0 };
    const left = hit.rect.x - origin.x;
    const top = hit.rect.y - origin.y;
    el.style.transform = `translate(${left}px, ${top}px)`;
    el.style.width = `${hit.rect.w}px`;
    el.style.height = `${hit.rect.h}px`;

    const name = hit.label?.trim() || hit.tagName.toLowerCase();
    const size = `${Math.round(hit.rect.w)}×${Math.round(hit.rect.h)}`;
    pill.textContent = `${name} · ${size}`;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const fitsAbove = hit.rect.y >= 28;
    const fitsBelow = hit.rect.y + hit.rect.h + 28 <= vh;
    setAttr(pill, 'data-below', !fitsAbove && fitsBelow);
    setAttr(pill, 'data-inside', !fitsAbove && !fitsBelow);
    el.hidden = false;
    const pillW = Math.min(240, pill.offsetWidth || Math.min(240, pill.textContent.length * 7 + 14));
    const minLeft = 8 - hit.rect.x;
    const maxLeft = vw - 8 - pillW - hit.rect.x;
    const clampedLeft =
      minLeft > maxLeft
        ? minLeft
        : Math.max(minLeft, Math.min(maxLeft, !fitsAbove && !fitsBelow ? 6 : 0));
    pill.style.left = `${Math.round(clampedLeft)}px`;
  }

  function schedule(): void {
    if (rafId === 0) rafId = requestAnimationFrame(flush);
  }

  function destroy(): void {
    if (signal.aborted) return;
    cancelFrame();
    clear();
    life.abort();
    el.remove();
  }

  options.signal.addEventListener('abort', destroy, { once: true });

  listenTarget.addEventListener(
    'pointermove',
    (raw) => {
      const event = raw as PointerEvent;
      lastPoint = { x: event.clientX, y: event.clientY };
      altDown = event.altKey;
      if (!canHighlight()) {
        cancelFrame();
        clear();
        return;
      }
      schedule();
    },
    { signal },
  );

  listenTarget.addEventListener(
    'pointerleave',
    () => {
      lastPoint = null;
      cancelFrame();
      clear();
    },
    { signal },
  );

  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Alt' && !event.altKey) return;
      altDown = true;
      cancelFrame();
      clear();
    },
    { capture: true, signal },
  );

  window.addEventListener(
    'keyup',
    (event) => {
      if (event.key !== 'Alt' && event.altKey) return;
      if (!altDown) return;
      altDown = false;
      if (canHighlight() && lastPoint) schedule();
    },
    { capture: true, signal },
  );

  window.addEventListener(
    'blur',
    () => {
      altDown = false;
      cancelFrame();
      clear();
    },
    { signal },
  );

  return {
    el,
    currentTarget: () => current,
    setEnabled(next) {
      enabled = next;
      if (!enabled) {
        cancelFrame();
        clear();
      } else if (canHighlight() && lastPoint) {
        schedule();
      }
    },
    clear() {
      cancelFrame();
      clear();
    },
    destroy,
  };
}
