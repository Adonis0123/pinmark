import { h, icon, iconButton, setAttr } from './dom.js';
import { isImeKey } from './ime.js';
import { deepActiveElement } from './layers.js';
import type { Strings } from './strings.js';
import { isEditable } from './transfer.js';

export type RetakeEngine = 'display-media' | 'snapdom';
export type RetakeState = 'idle' | 'counting' | 'capturing';

export type RetakeBarOptions = {
  strings: Strings;
  signal: AbortSignal;
  /** Seconds for the delayed capture button. Default: 5. */
  delaySeconds?: number;
  /** Active capture engine when engine switching is offered. */
  engine?: RetakeEngine;
  /** Available capture engines; overflow menu is shown when more than one is provided. */
  engines?: readonly RetakeEngine[];
  /** Triggered on "Capture now", Space key, or when the countdown reaches 0. */
  onCapture(engine?: RetakeEngine): void | Promise<void>;
  /** Triggered on "Back" or Escape while idle. */
  onBack(): void;
  /** Called when the user switches engine from the overflow menu. */
  onEngineChange?(engine: RetakeEngine): void;
};

export type RetakeBar = {
  el: HTMLElement;
  getState(): RetakeState;
  getRemaining(): number;
  getEngine(): RetakeEngine | undefined;
  startDelay(seconds?: number): void;
  cancelDelay(): void;
  reset(): void;
  destroy(): void;
};

const DEFAULT_DELAY_SECONDS = 5;

const POINTER_SHIELD_EVENTS = [
  'pointerdown',
  'mousedown',
  'pointerup',
  'pointercancel',
  'mouseup',
  'touchstart',
  'touchend',
] as const;

function isSpaceKey(event: KeyboardEvent): boolean {
  return event.code === 'Space' || event.key === ' ' || event.key === 'Spacebar';
}

function isEditableNode(target: EventTarget | null | undefined): boolean {
  if (isEditable(target ?? undefined)) return true;
  if (!(target instanceof HTMLElement)) return false;
  const ce = target.getAttribute('contenteditable');
  if (ce !== null && ce.toLowerCase() !== 'false') return true;
  return target.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}

function isEditableEvent(event: KeyboardEvent): boolean {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  if (isEditableNode(path[0]) || isEditableNode(event.target)) return true;
  return isEditableNode(deepActiveElement());
}

/**
 * Timeless deferred-capture bar:
 * - Idle: 3 primary controls (`Capture now`, `5s delay`, `Back`) + optional engine switch overflow.
 * - Ticking: countdown badge (`Ns`) + `Cancel` only.
 * - Capture-phase pointer shielding prevents clicks on the bar from collapsing open host dropdowns.
 * - `swallowSpace` window capture `keydown`/`keyup` lets Space capture open menus/tooltips cleanly
 *   without scrolling or activating host buttons, while skipping editable inputs and IME events.
 */
export function createRetakeBar(options: RetakeBarOptions): RetakeBar {
  const words = options.strings.retake;
  const toolbarWords = options.strings.toolbar;
  const delaySeconds = Math.max(1, Math.round(options.delaySeconds ?? DEFAULT_DELAY_SECONDS));
  const engines = options.engines ? [...options.engines] : [];
  let selectedEngine: RetakeEngine | undefined = options.engine ?? engines[0];

  const life = new AbortController();
  const { signal } = life;

  let state: RetakeState = 'idle';
  let remaining = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let menuOpen = false;
  let swallowedSpace = false;

  const menuSlot = h('div', { class: 'above' });

  const grip = iconButton('grip', toolbarWords.moveHow, {
    class: 'icon-btn grip',
    title: toolbarWords.move,
  });
  const captureBtn = h(
    'button',
    { type: 'button', class: 'btn primary', 'data-action': 'capture', title: words.pressSpace },
    words.captureNow,
  );
  const delayBtn = h(
    'button',
    { type: 'button', class: 'btn ghost', 'data-action': 'delay' },
    words.delay5s,
  );
  const backBtn = h(
    'button',
    { type: 'button', class: 'btn ghost', 'data-action': 'back' },
    words.back,
  );
  const hintEl = h('span', { class: 'retake-hint' }, words.pressSpace);

  const engineBtn =
    engines.length > 1
      ? iconButton('more', words.switchEngine, {
          'aria-haspopup': 'menu',
          'aria-expanded': 'false',
          'data-action': 'engine',
        })
      : null;

  const secondsEl = h('span', { class: 'retake-seconds' });
  const countdownEl = h(
    'span',
    { class: 'retake-countdown', role: 'status', 'aria-live': 'polite', hidden: true },
    h('span', { class: 'retake-dot', 'aria-hidden': 'true' }),
    secondsEl,
  );
  const cancelBtn = h(
    'button',
    { type: 'button', class: 'btn danger', 'data-action': 'cancel', hidden: true },
    words.cancel,
  );

  const bar = h(
    'div',
    { class: 'retake-bar', role: 'toolbar', 'aria-label': words.name },
    grip,
    captureBtn,
    delayBtn,
    backBtn,
    hintEl,
    engineBtn,
    countdownEl,
    cancelBtn,
  );
  const el = h('div', { class: 'retake-dock', 'data-state': state }, menuSlot, bar);

  let offset = { x: 0, y: 0 };
  function positionMenu(): void {
    const barRect = bar.getBoundingClientRect();
    const flipBelow =
      barRect.height > 0 &&
      barRect.top < 180 &&
      window.innerHeight - barRect.bottom > barRect.top;
    setAttr(menuSlot, 'data-flip-below', flipBelow);
    const menu = menuSlot.querySelector<HTMLElement>(':scope > .menu');
    if (!engineBtn || !menu || barRect.width === 0) {
      menuSlot.style.removeProperty('--popover-x');
      return;
    }
    const anchorRect = engineBtn.getBoundingClientRect();
    const popW = menu.offsetWidth || 240;
    const margin = 12;
    const dockCenter = barRect.left + barRect.width / 2;
    const targetCenter = anchorRect.left + anchorRect.width / 2;
    const minCenter = margin + popW / 2;
    const maxCenter = Math.max(minCenter, window.innerWidth - margin - popW / 2);
    const clampedCenter = Math.max(minCenter, Math.min(maxCenter, targetCenter));
    menuSlot.style.setProperty('--popover-x', `${Math.round(clampedCenter - dockCenter)}px`);
  }

  function moveTo(next: { x: number; y: number }): void {
    const box = bar.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) {
      offset = next;
    } else {
      const home = { left: box.left - offset.x, top: box.top - offset.y };
      const margin = 8;
      const limit = (value: number, start: number, size: number, total: number) =>
        Math.min(Math.max(value, margin - start), Math.max(margin - start, total - margin - size - start));
      offset = {
        x: limit(next.x, home.left, box.width, window.innerWidth),
        y: limit(next.y, home.top, box.height, window.innerHeight),
      };
    }
    el.style.setProperty('--dx', `${offset.x}px`);
    el.style.setProperty('--dy', `${offset.y}px`);
    positionMenu();
  }

  let drag: { id: number; x: number; y: number; from: { x: number; y: number } } | null = null;
  function beginGripDrag(event: PointerEvent): void {
    if (event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, from: offset };
    try {
      grip.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointer events in tests or detached nodes may not support pointer capture.
    }
  }
  function endGripDrag(pointerId?: number): void {
    if (!drag) return;
    if (pointerId !== undefined && drag.id !== pointerId) return;
    const id = drag.id;
    drag = null;
    try {
      if (grip.hasPointerCapture?.(id)) grip.releasePointerCapture?.(id);
    } catch {
      // Ignore capture release errors if capture was already lost.
    }
  }
  window.addEventListener(
    'pointermove',
    (event) => {
      if (drag?.id !== event.pointerId) return;
      if (event.pointerType === 'mouse' && event.buttons === 0) {
        endGripDrag(event.pointerId);
        return;
      }
      moveTo({ x: drag.from.x + event.clientX - drag.x, y: drag.from.y + event.clientY - drag.y });
    },
    { signal },
  );
  for (const type of ['pointerup', 'pointercancel'] as const) {
    window.addEventListener(
      type,
      (event) => endGripDrag((event as PointerEvent).pointerId),
      { signal },
    );
  }
  grip.addEventListener(
    'lostpointercapture',
    (event) => endGripDrag((event as PointerEvent).pointerId),
    { signal },
  );
  grip.addEventListener(
    'keydown',
    (event) => {
      const step = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[
        event.key
      ];
      if (!step) return;
      event.preventDefault();
      event.stopPropagation();
      moveTo({ x: offset.x + step[0]!, y: offset.y + step[1]! });
    },
    { signal },
  );
  window.addEventListener(
    'resize',
    () => {
      if (offset.x !== 0 || offset.y !== 0) moveTo(offset);
      else positionMenu();
    },
    { signal },
  );

  function clearTimer(): void {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  function engineLabel(engine: RetakeEngine): string {
    return engine === 'snapdom' ? words.engineSnapdom : words.engineDisplayMedia;
  }

  function closeMenu(): void {
    if (!menuOpen) return;
    menuOpen = false;
    menuSlot.replaceChildren();
    if (engineBtn) setAttr(engineBtn, 'aria-expanded', 'false');
  }

  function openMenu(): void {
    if (!engineBtn || state !== 'idle') return;
    menuOpen = true;
    setAttr(engineBtn, 'aria-expanded', 'true');
    const menu = h(
      'div',
      { class: 'menu float retake-menu', role: 'menu', 'aria-label': words.switchEngine },
      ...engines.map((engine) => {
        const isCurrent = engine === selectedEngine;
        const item = h(
          'button',
          {
            type: 'button',
            class: 'menu-item',
            role: 'menuitemradio',
            'aria-checked': String(isCurrent),
            'data-engine': engine,
          },
          engineLabel(engine),
          isCurrent ? h('span', { class: 'retake-engine-check' }, icon('check')) : null,
        );
        item.addEventListener(
          'click',
          () => {
            selectedEngine = engine;
            closeMenu();
            options.onEngineChange?.(engine);
          },
          { signal },
        );
        return item;
      }),
    );
    menuSlot.replaceChildren(menu);
    positionMenu();
  }

  function render(): void {
    el.dataset.state = state;
    const isCounting = state === 'counting';
    const isCapturing = state === 'capturing';

    captureBtn.hidden = isCounting;
    delayBtn.hidden = isCounting;
    backBtn.hidden = isCounting;
    hintEl.hidden = isCounting;
    if (engineBtn) engineBtn.hidden = isCounting;

    captureBtn.disabled = isCapturing;
    delayBtn.disabled = isCapturing;
    backBtn.disabled = isCapturing;
    if (engineBtn) engineBtn.disabled = isCapturing;

    countdownEl.hidden = !isCounting;
    cancelBtn.hidden = !isCounting;
    if (isCounting) {
      secondsEl.textContent = words.countdown(remaining);
    }
  }

  function triggerCapture(): void {
    if (signal.aborted || state === 'capturing') return;
    clearTimer();
    closeMenu();
    remaining = 0;
    state = 'capturing';
    render();

    const finish = () => {
      if (!signal.aborted && state === 'capturing') {
        state = 'idle';
        render();
      }
    };

    try {
      const result = options.onCapture(selectedEngine);
      if (result && typeof result.then === 'function') {
        void result.then(finish, finish);
      } else {
        finish();
      }
    } catch {
      finish();
    }
  }

  function startDelay(seconds = delaySeconds): void {
    if (signal.aborted || state === 'capturing') return;
    clearTimer();
    closeMenu();
    remaining = Math.max(1, Math.round(seconds));
    state = 'counting';
    render();
    timer = setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        secondsEl.textContent = words.countdown(remaining);
        return;
      }
      clearTimer();
      triggerCapture();
    }, 1000);
  }

  function cancelDelay(): void {
    clearTimer();
    remaining = 0;
    if (state === 'counting') {
      state = 'idle';
      render();
    }
  }

  function reset(): void {
    clearTimer();
    closeMenu();
    remaining = 0;
    swallowedSpace = false;
    state = 'idle';
    render();
  }

  function destroy(): void {
    if (signal.aborted) return;
    clearTimer();
    closeMenu();
    life.abort();
    el.remove();
  }

  options.signal.addEventListener('abort', destroy, { once: true });

  captureBtn.addEventListener('click', () => triggerCapture(), { signal });
  delayBtn.addEventListener('click', () => startDelay(), { signal });
  backBtn.addEventListener(
    'click',
    () => {
      if (state === 'capturing') return;
      closeMenu();
      options.onBack();
    },
    { signal },
  );
  cancelBtn.addEventListener('click', () => cancelDelay(), { signal });
  engineBtn?.addEventListener('click', () => (menuOpen ? closeMenu() : openMenu()), { signal });

  // Capture-phase pointer shielding prevents clicks on RetakeBar from triggering host
  // document/window outside-click listeners or stealing focus from open host dropdowns.
  const shieldPointer = (type: (typeof POINTER_SHIELD_EVENTS)[number], event: Event) => {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (type === 'pointerdown' && (path.includes(grip) || event.target === grip)) {
      beginGripDrag(event as PointerEvent);
    } else if (type === 'pointerup' || type === 'pointercancel') {
      endGripDrag((event as PointerEvent).pointerId);
    }
    if (
      type === 'mousedown' ||
      (type === 'pointerdown' && (event as PointerEvent).pointerType !== 'touch')
    ) {
      event.preventDefault();
    }
    event.stopPropagation();
    event.stopImmediatePropagation();
  };

  for (const type of POINTER_SHIELD_EVENTS) {
    window.addEventListener(
      type,
      (event) => {
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
        if (path.includes(el)) shieldPointer(type, event);
      },
      { capture: true, signal },
    );
    // Fallback when `el` is not attached to `window.document`.
    el.addEventListener(type, (event) => shieldPointer(type, event), { capture: true, signal });
  }
  el.addEventListener('click', (event) => event.stopPropagation(), { signal });

  function swallowSpaceKeydown(event: KeyboardEvent): void {
    if (isImeKey(event)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      if (state === 'counting') cancelDelay();
      else if (menuOpen) closeMenu();
      else if (state === 'idle') options.onBack();
      return;
    }
    if (!isSpaceKey(event) || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isEditableEvent(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    swallowedSpace = true;
    if (!event.repeat && state === 'idle') triggerCapture();
  }

  function swallowSpaceKeyup(event: KeyboardEvent): void {
    if (isImeKey(event)) return;
    if (!isSpaceKey(event) || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!swallowedSpace && isEditableEvent(event)) return;
    swallowedSpace = false;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  window.addEventListener('keydown', swallowSpaceKeydown, { capture: true, signal });
  window.addEventListener('keyup', swallowSpaceKeyup, { capture: true, signal });

  render();

  return {
    el,
    getState: () => state,
    getRemaining: () => remaining,
    getEngine: () => selectedEngine,
    startDelay,
    cancelDelay,
    reset,
    destroy,
  };
}
