import { h, icon, iconButton, setAttr } from './dom.js';
import { keyLabel } from './keys.js';
import type { Strings } from './strings.js';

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
  update(state: CapsuleState): void;
  notify(notice: Notice | null): void;
  /** Moves focus into the Keep/Discard confirmation controls. */
  focusConfirm(): void;
  /** Moves menu and notices up by this much, over a note that is docked above the bar. */
  lift(height: number): void;
  clamp(): void;
};

const SUCCESS_MS = 2600;

export function createCapsule(options: {
  signal: AbortSignal;
  strings: Strings;
  onTool(tool: Tool): void;
  onRetake?: () => void;
  onInspect?: () => void;
  onExport(): void;
  onSend(): void;
  onClose(): void;
  onDiscard(): void;
  onKeep(): void;
}): Capsule {
  const { signal } = options;
  const { toolbar: words, confirm, hints } = options.strings;
  const longestHint = hints.count(99).wide;
  const on = (el: HTMLElement, run: () => void) => el.addEventListener('click', run, { signal });

  const grip = iconButton('grip', words.moveHow, {
    class: 'icon-btn grip',
    title: words.move,
  });
  const annotate = iconButton('comment', words.annotate);
  const arrow = iconButton('arrow', words.arrow);
  const redact = iconButton('redact', words.blackOut);
  const retakeButton = options.onRetake ? iconButton('camera', words.retake) : null;
  const inspectButton = options.onInspect
    ? iconButton('inspect', words.inspect, { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' })
    : null;
  const hint = h('span', { class: 'hint' });
  const paste = h('span', { class: 'keys' }, h('kbd', {}, keyLabel('V')), ` ${words.pasteImage}`);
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
      retakeButton,
      inspectButton,
      hint,
      paste,
      exportButton,
      send,
      close,
      keep,
      discard,
    ],
  );
  const dock = h('div', { class: 'dock' }, above, bar);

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
    notify,
    focusConfirm: () => {
      if (!keep.hidden) keep.focus({ preventScroll: true });
    },
    lift: (height) => above.style.setProperty('--lift', `${height}px`),
    clamp: () => {
      if (offset.x !== 0 || offset.y !== 0) moveTo(offset);
    },
    update(state) {
      const asking = state.confirm !== null;
      const regular = [
        grip,
        annotate,
        arrow,
        redact,
        ...(retakeButton ? [retakeButton] : []),
        ...(inspectButton ? [inspectButton] : []),
        exportButton,
        send,
        close,
      ];
      for (const el of regular) el.hidden = asking;
      keep.hidden = discard.hidden = !asking;
      hint.textContent = state.confirm ?? state.hint;
      hint.dataset.longest = asking ? '' : longestHint;
      hint.title = hint.textContent;
      paste.hidden = asking || !state.offerPaste;
      setAttr(annotate, 'aria-pressed', String(state.tool === 'annotate'));
      setAttr(arrow, 'aria-pressed', String(state.tool === 'arrow'));
      setAttr(redact, 'aria-pressed', String(state.tool === 'redact'));
      if (inspectButton) setAttr(inspectButton, 'aria-expanded', String(Boolean(state.inspectOpen)));
      setAttr(exportButton, 'aria-expanded', String(state.menuOpen));
      annotate.disabled = arrow.disabled = redact.disabled = exportButton.disabled = state.busy;
      if (retakeButton) retakeButton.disabled = state.busy;
      if (inspectButton) inspectButton.disabled = state.busy;
      send.disabled = state.busy || !state.canSend;
      send.textContent = state.sendLabel;
      send.title = words.withKey(state.sendTitle, keyLabel('Enter'));
      // Half a hint only looks broken. Hidden but still there, for screen readers.
      setAttr(hint, 'data-cut', !asking && hint.scrollWidth > hint.clientWidth);
    },
  };
}
