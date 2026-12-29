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

  const captureBtn = h(
    'button',
    { type: 'button', class: 'btn primary', 'data-action': 'capture', title: words.pressSpace },
    words.captureNow,
  );
  const delayBtn = h(
    'button',
    { type: 'button', class: 'btn', 'data-action': 'delay' },
    words.delay5s,
  );
  const backBtn = h(
    'button',
    { type: 'button', class: 'btn', 'data-action': 'back' },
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
    captureBtn,
    delayBtn,
    backBtn,
    hintEl,
    engineBtn,
    countdownEl,
    cancelBtn,
  );
  const el = h('div', { class: 'retake-dock', 'data-state': state }, menuSlot, bar);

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
