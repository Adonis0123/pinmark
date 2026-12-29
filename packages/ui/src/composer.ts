import { h, icon, setAttr } from './dom.js';
import { isImeKey, watchComposition } from './ime.js';
import { hasMod, historyKey } from './keys.js';
import { filesOf, hasFiles, namesOnly } from './transfer.js';
import type { Direction, Step } from './undo-order.js';
import { createUndoOrder } from './undo-order.js';

export { COMPOSER_CSS } from './composer-styles.js';
export type { Step } from './undo-order.js';

export type ComposerState = {
  /** As typed. Only the ends are trimmed, and only when it is submitted. */
  text: string;
  isDirty: boolean;
  isComposing: boolean;
  isTooLong: boolean;
};

export type ComposerOptions = {
  /** The saved text. Default: empty. */
  text?: string;
  /** There are no defaults, so that a caller cannot forget the language. */
  labels: {
    placeholder: string;
    /** Accessible name of the field. */
    name: string;
    submit: string;
    /** Optional short visible label inside the primary submit button (e.g. "Save"). */
    submitText?: string;
    /** Optional subtle keyboard shortcut hint in the footer (e.g. "↵ Save · ⇧↵ Line"). */
    shortcutHint?: string;
    /** Replaces `submit` while `canSubmit` is still waiting. Default: `submit`. */
    waiting?: string;
    /** Covers the box while files are held over it. */
    drop?: string;
  };
  /** Optional compact top context strip (e.g. mark index, target element tag, cancel hint). */
  header?: {
    badge?: string;
    target?: string;
    hint?: string;
  };
  /**
   * Counts everything in the field, blanks and line breaks at the ends too, in UTF-16 units like
   * `maxlength`. Longer text stays, is marked, and cannot be submitted. Nothing is ever cut.
   */
  limit?: {
    max: number;
    /** Shown from 90 % on. */
    counter(count: number, max: number): string;
    tooLong(count: number, max: number): string;
  };
  /**
   * Gets the trimmed text. A promise makes the button wait visibly and submit once it gives `true`;
   * typing calls the wait off. Default: anything but blank text.
   */
  canSubmit?(text: string): boolean | Promise<boolean>;
  slots?: { leading?: Node[]; trailing?: Node[]; below?: Node[] };
  signal: AbortSignal;
  onSubmit(value: { text: string; isDirty: boolean }): void;
  onCancel?(reason: 'escape'): void;
  onChange?(state: ComposerState): void;
  /** Without it files are refused, but never opened by the page. */
  onFiles?(files: File[], from: 'paste' | 'drop'): void;
  /**
   * The box, or what is shown beside the text, has got another height. Called right away while
   * typing, before anything is painted.
   */
  onHeightChange?(height: number): void;
};

export type Composer = {
  el: HTMLElement;
  /** `isKeyboard` shows the focus ring, which a pointer user does not need beside the caret. */
  focus(options?: { isKeyboard?: boolean }): void;
  getState(): ComposerState;
  /** Starts over with this as the saved text. */
  reset(text: string): void;
  /** Ends a composition and keeps its text. Call it before reading the state for good. */
  endComposition(): void;
  /** Which edge of the box rests while it grows. With the bottom one, all but the text goes above it. */
  restOn(edge: 'top' | 'bottom'): void;
  /** For a change in a slot: asks `canSubmit` again and follows the new size. */
  refresh(): void;
  /** Puts a change made in a slot into the order of undo and redo. It has been done already. */
  addStep(step: Step): void;
  /**
   * For keys that arrive while the focus is outside of `el`; keys inside are handled already. True
   * when the key was used.
   */
  handleKey(event: KeyboardEvent): boolean;
};

const COUNTER_FROM = 0.9;
const LEAST_LINES = 3;

const isCoarse = (): boolean => matchMedia('(pointer: coarse)').matches;

/** A plain text field with one row of controls. Knows nothing about annotations or images. */
export function createComposer(options: ComposerOptions): Composer {
  const { labels, limit, signal, slots = {}, canSubmit = (text) => text !== '' } = options;
  const growsByItself = CSS.supports('field-sizing', 'content');

  const input = h('textarea', {
    rows: 1,
    placeholder: labels.placeholder,
    'aria-label': labels.name,
    dir: 'auto',
    spellcheck: 'true',
    autocomplete: 'off',
    enterkeyhint: isCoarse() ? 'enter' : 'done',
  });
  const spinner = h('span', { class: 'composer-spinner', 'aria-hidden': 'true' });
  const submitLabel = labels.submitText
    ? h('span', { class: 'composer-submit-label' }, labels.submitText)
    : null;
  const submit = h(
    'button',
    {
      type: 'button',
      class: 'composer-submit',
      ...(submitLabel && { 'data-labeled': true }),
    },
    icon('check'),
    submitLabel,
    spinner,
  );
  const status = h('p', { class: 'composer-status', role: 'status', hidden: true });

  const ctx =
    options.header && (options.header.badge || options.header.target || options.header.hint)
      ? h(
          'div',
          { class: 'composer-ctx' },
          h(
            'span',
            { class: 'composer-ctx-left' },
            options.header.badge ? h('span', { class: 'composer-ctx-badge' }, options.header.badge) : null,
            options.header.target
              ? h('span', { class: 'composer-ctx-target', title: options.header.target }, options.header.target)
              : null,
          ),
          options.header.hint ? h('span', { class: 'composer-ctx-hint' }, options.header.hint) : null,
        )
      : null;

  const row = h('div', { class: 'composer-row' }, input);
  const footerLeft = h(
    'div',
    { class: 'composer-footer-left' },
    ...(slots.leading ?? []),
    labels.shortcutHint ? h('span', { class: 'composer-hint' }, labels.shortcutHint) : null,
  );
  const footerRight = h(
    'div',
    { class: 'composer-footer-right' },
    ...(slots.trailing ?? []),
    submit,
  );
  const footer = h('div', { class: 'composer-footer' }, footerLeft, footerRight);

  // Extras sit between the writing surface and footer; when resting on bottom, extras move above the text.
  const extras = [...(slots.below ?? []), status];
  const el = h(
    'div',
    { class: 'composer', 'data-drop-label': labels.drop ?? '' },
    ctx,
    row,
    ...extras,
    footer,
  );

  let saved = options.text ?? '';
  let last = saved;
  let order = createUndoOrder();
  let wait: object | null = null;
  const isComposing = watchComposition(input, signal);
  const isFocused = () => (el.getRootNode() as Document | ShadowRoot).activeElement === input;

  function getState(): ComposerState {
    const text = input.value;
    return {
      text,
      isDirty: text.trim() !== saved.trim(),
      isComposing: isComposing(),
      isTooLong: limit !== undefined && text.length > limit.max,
    };
  }

  // --- Submitting ---------------------------------------------------------------------------

  function setWait(next: object | null): void {
    wait = next;
    setAttr(submit, 'aria-busy', next !== null && 'true');
    const label = next ? (labels.waiting ?? labels.submit) : labels.submit;
    submit.setAttribute('aria-label', label);
    submit.title = label;
  }

  function refresh(): void {
    const { text, isTooLong } = getState();
    const count = text.length;
    submit.disabled = isTooLong || canSubmit(text.trim()) === false;
    setAttr(input, 'aria-invalid', isTooLong && 'true');
    status.hidden = !limit || count < limit.max * COUNTER_FROM;
    if (!limit || status.hidden) return;
    status.dataset.tone = isTooLong ? 'error' : 'info';
    // A count that changes with every key is for the eye only.
    status.setAttribute('aria-live', isTooLong ? 'polite' : 'off');
    status.textContent = isTooLong ? limit.tooLong(count, limit.max) : limit.counter(count, limit.max);
  }
  function update(): void {
    refresh();
    settle();
  }

  function send(): void {
    if (wait || signal.aborted) return;
    const { text, isDirty, isTooLong } = getState();
    const verdict = !isTooLong && canSubmit(text.trim());
    if (verdict === false) return;
    if (verdict === true) return options.onSubmit({ text: text.trim(), isDirty });
    const mine = {};
    setWait(mine);
    void verdict.then((isReady) => {
      if (wait !== mine) return;
      setWait(null);
      if (isReady) send();
    });
  }

  // --- Size ---------------------------------------------------------------------------------

  let isAtEnd = true;
  /** Marks the edges where text is cut off. */
  function markEdges(): void {
    const hidden = input.scrollHeight - input.clientHeight;
    isAtEnd = input.scrollTop >= hidden - 1;
    setAttr(input, 'data-above', input.scrollTop > 1);
    setAttr(input, 'data-below', !isAtEnd);
  }

  /** Where the space around it runs out, the text gives way while always reserving footer space. */
  function setLeast(): void {
    const { lineHeight } = getComputedStyle(input);
    const { paddingTop, paddingBottom } = getComputedStyle(row);
    row.style.minHeight = '';
    const pad = (Number.parseFloat(paddingTop) || 0) + (Number.parseFloat(paddingBottom) || 0);
    const elStyle = getComputedStyle(el);
    const maxH = Number.parseFloat(elStyle.maxHeight);
    const border =
      (Number.parseFloat(elStyle.borderTopWidth) || 0) +
      (Number.parseFloat(elStyle.borderBottomWidth) || 0);
    const reserved = border + (ctx?.offsetHeight ?? 0) + footer.offsetHeight;
    const cap = Number.isFinite(maxH) && maxH > 0 ? Math.max(0, maxH - reserved) : Infinity;
    const desired = LEAST_LINES * (Number.parseFloat(lineHeight) || 0) + pad;
    const natural = input.scrollHeight > 0 ? input.scrollHeight + pad : desired;
    const least = Math.min(desired, natural, cap);
    if (Number.isFinite(maxH) && maxH > 0 && cap < desired) {
      // Tight height budget: let flex shrink the writing row so the footer never clips.
      row.style.minHeight = `${Math.max(0, Math.floor(cap))}px`;
    } else if (least > 0) {
      row.style.minHeight = `${least}px`;
    }
  }

  function fit(): void {
    if (!growsByItself) {
      const { scrollTop } = input;
      const { paddingTop, paddingBottom } = getComputedStyle(row);
      const pad = Number.parseFloat(paddingTop) + Number.parseFloat(paddingBottom);
      input.style.height = '0';
      const height = input.scrollHeight;
      input.style.height = '';
      // On the row, so that it still gives way when the space around it runs out.
      row.style.flexBasis = `${height + pad}px`;
      input.scrollTop = scrollTop;
    }
    setLeast();
    markEdges();
  }

  let resting: 'top' | 'bottom' = 'top';
  let lastMaxHeight = '';
  let size = { w: 0, h: 0, text: 0, extras: 0 };
  /** Follows a change of size. The line at the resting edge of the box stays where it is. */
  function settle(): void {
    const currentMaxHeight = el.style.maxHeight;
    if (currentMaxHeight !== lastMaxHeight) {
      lastMaxHeight = currentMaxHeight;
      setLeast();
    }
    const now = {
      w: el.offsetWidth,
      h: el.offsetHeight,
      text: input.offsetHeight,
      extras: extras.reduce((sum, node) => sum + (node instanceof HTMLElement ? node.offsetHeight : 0), 0),
    };
    const { selectionEnd, value } = input;
    // The caret mostly waits at the end of the text, also when an image has taken some of the room.
    if (isAtEnd || selectionEnd === value.length) input.scrollTop = input.scrollHeight;
    else if (resting === 'bottom' && size.text > 0) input.scrollTop += size.text - now.text;
    markEdges();
    const isOther = now.h !== size.h || now.extras !== size.extras;
    size = now;
    if (!isOther) return;
    options.onHeightChange?.(now.h);
    // The receiver may have given the text another height.
    if (input.offsetHeight !== now.text) settle();
  }
  const observer = new ResizeObserver(() => {
    if (el.offsetWidth !== size.w) fit();
    settle();
  });
  observer.observe(el);
  observer.observe(input);
  signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  input.addEventListener('scroll', markEdges, { passive: true, signal });

  /** Scrolling must stop at the ends of the box instead of going on with the page behind it. */
  function hasRoom(event: WheelEvent): boolean {
    for (const node of event.composedPath()) {
      if (node === el) return false;
      if (!(node instanceof HTMLElement)) continue;
      const { overflowX, overflowY } = getComputedStyle(node);
      const isMoving = (delta: number, at: number, room: number) =>
        delta < 0 ? at > 0 : delta > 0 && at < room - 1;
      const moves =
        (/auto|scroll/.test(overflowY) &&
          isMoving(event.deltaY, node.scrollTop, node.scrollHeight - node.clientHeight)) ||
        (/auto|scroll/.test(overflowX) &&
          isMoving(event.deltaX, node.scrollLeft, node.scrollWidth - node.clientWidth));
      if (moves) return true;
    }
    return false;
  }
  el.addEventListener(
    'wheel',
    (event) => {
      // With Control it is the zoom of the browser.
      if (!event.ctrlKey && !hasRoom(event)) event.preventDefault();
    },
    { passive: false, signal },
  );

  // --- Text and its undo steps --------------------------------------------------------------

  input.addEventListener(
    'input',
    (event) => {
      const { inputType = '' } = event as InputEvent;
      const { value } = input;
      if (inputType === 'historyUndo') order.travelled('undo', value);
      else if (inputType === 'historyRedo') order.travelled('redo', value);
      else if (value !== last) order.typed(inputType, last, value);
      last = value;
      if (wait) setWait(null);
      fit();
      update();
      options.onChange?.(getState());
    },
    { signal },
  );

  /** True when the browser has to go on with the text. */
  function travel(direction: Direction): boolean {
    if (order.next(direction) !== 'text') return false;
    if (!isFocused()) input.focus({ preventScroll: true });
    return true;
  }

  let isAllowed = false;
  // Undo from the menu of the browser arrives without a key.
  input.addEventListener(
    'beforeinput',
    (event) => {
      const direction = { historyUndo: 'undo', historyRedo: 'redo' }[event.inputType] as
        | Direction
        | undefined;
      if (!direction) return;
      if (!isAllowed && !travel(direction)) event.preventDefault();
      isAllowed = false;
    },
    { signal },
  );

  function insert(text: string): void {
    // The only way to insert text that native undo knows about.
    if (document.execCommand?.('insertText', false, text)) return;
    input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
    input.dispatchEvent(new InputEvent('input', { inputType: 'insertText', bubbles: true }));
  }

  // --- Keys ---------------------------------------------------------------------------------

  function consume(event: KeyboardEvent): true {
    event.preventDefault();
    event.stopImmediatePropagation();
    return true;
  }

  function handleKey(event: KeyboardEvent): boolean {
    if (isImeKey(event) || isComposing()) {
      // A dialog around the page must not take the key either, but the input method has to get it.
      if (event.key === 'Escape') event.stopImmediatePropagation();
      return event.key === 'Escape';
    }
    const isEnter = event.key === 'Enter';
    const direction = historyKey(event);
    const dialog = el.querySelector<HTMLDialogElement>('dialog[open]');
    if (dialog) {
      if (event.key === 'Escape') dialog.close();
      return event.key === 'Escape' || direction || (isEnter && hasMod(event)) ? consume(event) : false;
    }
    if (event.key === 'Escape') {
      consume(event);
      if (event.repeat) return true;
      if (wait) setWait(null);
      options.onCancel?.('escape');
      return true;
    }
    if (direction) {
      if (!travel(direction)) return consume(event);
      isAllowed = true;
      // Nobody else may use the key, and the browser still has to.
      event.stopImmediatePropagation();
      return true;
    }
    if (!isEnter) return false;
    const isInText = event.composedPath().includes(input);
    if (!hasMod(event)) {
      if (!isInText || event.shiftKey) return false;
      if (event.altKey) {
        insert('\n');
        return consume(event);
      }
      if (isCoarse()) return false;
    }
    consume(event);
    if (!event.repeat) send();
    return true;
  }

  let isTabbing = false;
  // On `window`, before dialogs and shortcuts of the page that listen on the document.
  window.addEventListener(
    'keydown',
    (event) => {
      isTabbing = event.key === 'Tab';
      // Whoever keeps Tab inside may have moved the focus before this listener ran.
      if (isTabbing && isFocused()) setAttr(el, 'data-ring', true);
      if (event.composedPath().includes(el)) handleKey(event);
    },
    { capture: true, signal },
  );
  window.addEventListener('pointerdown', () => (isTabbing = false), { capture: true, signal });
  input.addEventListener('focus', () => setAttr(el, 'data-ring', isTabbing), { signal });
  input.addEventListener('pointerdown', () => setAttr(el, 'data-ring', false), { signal });
  submit.addEventListener('click', send, { signal });

  // --- Files --------------------------------------------------------------------------------

  const { onFiles } = options;
  el.addEventListener(
    'paste',
    (event) => {
      const files = filesOf(event.clipboardData);
      if (files.length === 0 || !onFiles) return;
      const before = order.size();
      onFiles(files, 'paste');
      // Text that came along is pasted by the browser as usual, as a part of the same step.
      if (namesOnly(event.clipboardData?.getData('text/plain') ?? '', files)) event.preventDefault();
      else if (order.size() > before) order.joinPaste();
    },
    { signal },
  );
  el.addEventListener(
    'dragover',
    (event) => {
      if (!hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = onFiles ? 'copy' : 'none';
      setAttr(el, 'data-drop', onFiles !== undefined);
    },
    { signal },
  );
  el.addEventListener(
    'dragleave',
    (event) => {
      if (!(event.relatedTarget instanceof Node && el.contains(event.relatedTarget))) {
        setAttr(el, 'data-drop', false);
      }
    },
    { signal },
  );
  el.addEventListener(
    'drop',
    (event) => {
      setAttr(el, 'data-drop', false);
      if (!hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      if (!onFiles) return;
      onFiles(filesOf(event.dataTransfer), 'drop');
      input.focus({ preventScroll: true });
    },
    { signal },
  );

  function reset(text: string): void {
    saved = text;
    last = text;
    order = createUndoOrder();
    setWait(null);
    input.value = text;
    input.setSelectionRange(text.length, text.length);
    fit();
    refresh();
  }
  reset(saved);

  return {
    el,
    focus({ isKeyboard = false } = {}) {
      input.focus({ preventScroll: true });
      setAttr(el, 'data-ring', isKeyboard);
    },
    getState,
    reset,
    endComposition: () => {
      if (isComposing()) input.blur();
    },
    restOn(edge) {
      if (edge === resting) return;
      resting = edge;
      // Keep ctx at top and footer at bottom; move extras above the text when growing upward.
      if (edge === 'bottom') row.before(...extras.toReversed());
      else row.after(...extras);
    },
    refresh: update,
    addStep(step) {
      // Selecting the same place again ends the browser's current step, so that typing before and
      // after this one is taken back separately.
      if (isFocused() && !isComposing()) {
        input.setSelectionRange(input.selectionStart, input.selectionEnd, input.selectionDirection);
      }
      if (wait) setWait(null);
      order.add(step);
    },
    handleKey,
  };
}
