import { h, icon, iconButton, setAttr } from './dom.js';
import { keyLabel } from './keys.js';
import type { Strings } from './strings.js';
import type { ResolvedTheme } from './theme.js';

export type Tool = 'annotate' | 'arrow' | 'redact' | 'crop';
export type Notice = {
  tone: 'progress' | 'success' | 'error' | 'info';
  text: string;
  action?: { label: string; run(): void };
};

export type CapsuleState = {
  tool: Tool;
  hint: string;
  /** Mentions that an image can be pasted. */
  offerPaste: boolean;
  /** Image not ready, or an action is running that must not be repeated. */
  busy: boolean;
  canSend: boolean;
  /** What the main button does with the chosen output. */
  sendLabel: string;
  sendTitle: string;
  menuOpen: boolean;
  /** Whether the Dev Info inspector popover is currently open. */
  inspectOpen?: boolean;
  /** Current resolved theme for the sun/moon toggle icon. */
  theme?: ResolvedTheme;
  /** Set while asking whether to throw annotations away. */
  confirm: string | null;
};

export type Capsule = {
  dock: HTMLElement;
  /** Slot above the bar for the menu, inspector and notices. */
  above: HTMLElement;
  exportButton: HTMLButtonElement;
  inspectButton: HTMLButtonElement | null;
  retakeButton: HTMLButtonElement | null;
  themeButton: HTMLButtonElement | null;
  update(state: CapsuleState): void;
  /** Updates theme toggle icon and label in place without re-rendering unrelated canvas controls. */
  setTheme(theme: ResolvedTheme): void;
  notify(notice: Notice | null): void;
  /** Moves focus into the Keep/Discard confirmation controls. */
  focusConfirm(): void;
  /** Moves menu and notices up by this much, over a note that is docked above the bar. */
  lift(height: number): void;
  /** Anchors the open popover (`.menu` / `.inspector`) to its trigger and flips below when near top. */
  positionAbove(anchor?: HTMLElement | null): void;
  clamp(): void;
};

const SUCCESS_MS = 2600;
const FLIP_BELOW_THRESHOLD = 260;

export function createCapsule(options: {
  signal: AbortSignal;
  strings: Strings;
  onTool(tool: Tool): void;
  onRetake?: () => void;
  onInspect?: () => void;
  onToggleTheme?: () => void;
  onExport(): void;
  onSend(): void;
  onClose(): void;
  onDiscard(): void;
  onKeep(): void;
}): Capsule {
  const { signal } = options;
  const { toolbar: words, confirm, theme: themeWords } = options.strings;
  const on = (el: HTMLElement, run: () => void) => el.addEventListener('click', run, { signal });
  const sep = () => h('span', { class: 'capsule-sep', 'aria-hidden': 'true' });

  const grip = iconButton('grip', words.moveHow, {
    class: 'icon-btn grip',
    title: words.move,
  });
  const annotate = iconButton('comment', words.annotate);
  const arrow = iconButton('arrow', words.arrow);
  const redact = iconButton('redact', words.blackOut);
  const sepTools = sep();
  const retakeButton = options.onRetake ? iconButton('camera', words.retake) : null;
  const inspectButton = options.onInspect
    ? iconButton('inspect', words.inspect, { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' })
    : null;
  const themeButton = options.onToggleTheme
    ? iconButton('moon', themeWords.switchToDark, { 'data-action': 'theme' })
    : null;
  const hasUtilities = Boolean(retakeButton || inspectButton || themeButton);
  const sepUtilities = hasUtilities ? sep() : null;
  const hint = h('span', { class: 'hint' });
  const paste = h('span', { class: 'keys' }, h('kbd', {}, keyLabel('V')), ` ${words.pasteImage}`);
  const sepActions = sep();
  const exportButton = iconButton('export', words.export, { 'aria-haspopup': 'menu' });
  const send = h('button', { type: 'button', class: 'btn primary' });
  const close = iconButton('close', words.close);
  const keep = h('button', { type: 'button', class: 'btn' }, confirm.keep);
  const discard = h('button', { type: 'button', class: 'btn danger' }, confirm.discard);
  on(annotate, () => options.onTool('annotate'));
  on(arrow, () => options.onTool('arrow'));
  on(redact, () => options.onTool('redact'));
  if (retakeButton && options.onRetake) on(retakeButton, options.onRetake);
  if (inspectButton && options.onInspect) on(inspectButton, options.onInspect);
  if (themeButton && options.onToggleTheme) on(themeButton, options.onToggleTheme);
  on(exportButton, options.onExport);
  on(send, options.onSend);
  on(close, options.onClose);
  on(keep, options.onKeep);
  on(discard, options.onDiscard);

  const live = h('div', { role: 'status', 'aria-live': 'polite' });
  const above = h('div', { class: 'above' }, live);
  const bar = h(
    'div',
    { class: 'capsule', role: 'toolbar', 'aria-label': words.name },
    ...[
      grip,
      annotate,
      arrow,
      redact,
      sepTools,
      retakeButton,
      inspectButton,
      themeButton,
      sepUtilities,
      hint,
      paste,
      sepActions,
      exportButton,
      send,
      close,
      keep,
      discard,
    ],
  );
  const dock = h('div', { class: 'dock' }, above, bar);

  let currentAnchor: HTMLElement | null = null;
  let currentLift = 0;
  let lastThemeIcon: ResolvedTheme | null = null;

  function applyThemeButton(theme: ResolvedTheme): void {
    if (!themeButton) return;
    const label = theme === 'dark' ? themeWords.switchToLight : themeWords.switchToDark;
    themeButton.setAttribute('aria-label', label);
    themeButton.title = label;
    if (lastThemeIcon !== theme) {
      lastThemeIcon = theme;
      themeButton.replaceChildren(icon(theme === 'dark' ? 'sun' : 'moon'));
    }
  }

  function positionAbove(anchor: HTMLElement | null | undefined = currentAnchor): void {
    currentAnchor = anchor ?? null;
    const barRect = bar.getBoundingClientRect();
    const popover = above.querySelector<HTMLElement>(':scope > .menu, :scope > .inspector');
    const liveHeight = live.offsetHeight > 0 ? live.offsetHeight + 8 : 0;
    const viewportH = window.innerHeight;
    const availAbove =
      barRect.height > 0
        ? Math.max(0, Math.floor(barRect.top - 10 - currentLift - liveHeight - 12))
        : Math.max(0, viewportH - 120 - currentLift);
    const availBelow =
      barRect.height > 0
        ? Math.max(0, Math.floor(viewportH - barRect.bottom - 10 - 12))
        : 0;
    const neededAbove = popover
      ? Math.min(FLIP_BELOW_THRESHOLD, popover.offsetHeight || FLIP_BELOW_THRESHOLD)
      : FLIP_BELOW_THRESHOLD;
    const flipBelow =
      barRect.height > 0 &&
      availAbove < neededAbove &&
      availBelow > availAbove;
    setAttr(above, 'data-flip-below', flipBelow);
    const maxRoom = flipBelow ? availBelow : availAbove;
    above.style.setProperty('--popover-max-h', `${Math.max(0, maxRoom)}px`);

    if (!currentAnchor || !popover || barRect.width === 0) {
      above.style.removeProperty('--popover-x');
      return;
    }
    const anchorRect = currentAnchor.getBoundingClientRect();
    const popW = popover.offsetWidth || 296;
    const margin = 12;
    const dockCenter = barRect.left + barRect.width / 2;
    const targetCenter = anchorRect.left + anchorRect.width / 2;
    const minCenter = margin + popW / 2;
    const maxCenter = Math.max(minCenter, window.innerWidth - margin - popW / 2);
    const clampedCenter = Math.max(minCenter, Math.min(maxCenter, targetCenter));
    above.style.setProperty('--popover-x', `${Math.round(clampedCenter - dockCenter)}px`);
  }

  let offset = { x: 0, y: 0 };
  function moveTo(next: { x: number; y: number }): void {
    // Measured at the current offset, so the limits stay right after a resize.
    const box = bar.getBoundingClientRect();
    const home = { left: box.left - offset.x, top: box.top - offset.y };
    const margin = 8;
    const limit = (value: number, start: number, size: number, total: number) =>
      Math.min(Math.max(value, margin - start), Math.max(margin - start, total - margin - size - start));
    offset = {
      x: limit(next.x, home.left, box.width, window.innerWidth),
      y: limit(next.y, home.top, box.height, window.innerHeight),
    };
    dock.style.setProperty('--dx', `${offset.x}px`);
    dock.style.setProperty('--dy', `${offset.y}px`);
    positionAbove();
  }

  let drag: { id: number; x: number; y: number; from: { x: number; y: number } } | null = null;
  grip.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0) return;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, from: offset };
      grip.setPointerCapture?.(event.pointerId);
    },
    { signal },
  );
  grip.addEventListener(
    'pointermove',
    (event) => {
      if (drag?.id !== event.pointerId) return;
      moveTo({ x: drag.from.x + event.clientX - drag.x, y: drag.from.y + event.clientY - drag.y });
    },
    { signal },
  );
  for (const type of ['pointerup', 'pointercancel'] as const) {
    grip.addEventListener(type, () => (drag = null), { signal });
  }
  grip.addEventListener(
    'keydown',
    (event) => {
      const step = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[
        event.key
      ];
      if (!step) return;
      event.preventDefault();
      moveTo({ x: offset.x + step[0]!, y: offset.y + step[1]! });
    },
    { signal },
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  function notify(notice: Notice | null): void {
    clearTimeout(timer);
    live.replaceChildren();
    if (!notice || signal.aborted) return;
    const lead = {
      progress: () => h('span', { class: 'spinner', 'aria-hidden': 'true' }),
      success: () => icon('check'),
      error: () => icon('alert'),
      info: () => null,
    }[notice.tone]();
    const dismiss = notice.tone === 'error' ? iconButton('close', words.dismiss) : null;
    dismiss?.addEventListener('click', () => notify(null), { signal });
    const { action } = notice;
    const button = action ? h('button', { type: 'button', class: 'btn' }, action.label) : null;
    button?.addEventListener('click', () => action?.run(), { signal });
    live.append(
      h('div', { class: 'notice float', 'data-tone': notice.tone }, lead, h('p', {}, notice.text), button, dismiss),
    );
    if (notice.tone === 'success') timer = setTimeout(() => notify(null), SUCCESS_MS);
  }

  return {
    dock,
    above,
    exportButton,
    inspectButton,
    retakeButton,
    themeButton,
    notify,
    focusConfirm: () => {
      if (!keep.hidden) keep.focus({ preventScroll: true });
    },
    setTheme: applyThemeButton,
    lift: (height) => {
      currentLift = Math.max(0, height);
      above.style.setProperty('--lift', `${currentLift}px`);
      positionAbove();
    },
    positionAbove,
    clamp: () => {
      if (offset.x !== 0 || offset.y !== 0) moveTo(offset);
      else positionAbove();
    },
    update(state) {
      const asking = state.confirm !== null;
      const regular = [
        grip,
        annotate,
        arrow,
        redact,
        sepTools,
        ...(retakeButton ? [retakeButton] : []),
        ...(inspectButton ? [inspectButton] : []),
        ...(themeButton ? [themeButton] : []),
        ...(sepUtilities ? [sepUtilities] : []),
        sepActions,
        exportButton,
        send,
        close,
      ];
      for (const el of regular) el.hidden = asking;
      keep.hidden = discard.hidden = !asking;
      hint.textContent = state.confirm ?? state.hint;
      hint.title = hint.textContent;
      setAttr(hint, 'data-passive', !asking);
      paste.hidden = asking || !state.offerPaste;
      setAttr(annotate, 'aria-pressed', String(state.tool === 'annotate'));
      setAttr(arrow, 'aria-pressed', String(state.tool === 'arrow'));
      setAttr(redact, 'aria-pressed', String(state.tool === 'redact'));
      if (inspectButton) setAttr(inspectButton, 'aria-expanded', String(Boolean(state.inspectOpen)));
      setAttr(exportButton, 'aria-expanded', String(state.menuOpen));
      applyThemeButton(state.theme === 'dark' ? 'dark' : 'light');
      annotate.disabled = arrow.disabled = redact.disabled = exportButton.disabled = state.busy;
      if (retakeButton) retakeButton.disabled = state.busy;
      if (inspectButton) inspectButton.disabled = state.busy;
      send.disabled = state.busy || !state.canSend;
      send.textContent = state.sendLabel;
      send.title = words.withKey(state.sendTitle, keyLabel('Enter'));
      // Half a hint only looks broken. Hidden but still there, for screen readers.
      setAttr(hint, 'data-cut', !asking && hint.scrollWidth > hint.clientWidth);
      positionAbove();
    },
  };
}
