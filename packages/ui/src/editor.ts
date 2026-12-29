import type { AttachmentLimits, SessionAsset } from '@ua/core';
import type { Composer } from './composer.js';
import { createComposer } from './composer.js';
import { h, icon } from './dom.js';
import type { Strings } from './strings.js';
import type { AttachmentTray, TakenImages } from './tray.js';
import { createAttachmentTray } from './tray.js';

/**
 * Outputs put the notes of a session into one prompt and carry any length themselves. Seven notes of
 * this size and the words around them still fit the 32,000 characters that GPT image models take.
 */
export const MAX_NOTE_LENGTH = 4000;

export type NoteDraft = {
  comment: string;
  /** False when an existing annotation was opened and left as it was. */
  isChanged: boolean;
  /** Neither text nor an image. */
  isEmpty: boolean;
  isTooLong: boolean;
};

export type NoteEditor = Pick<Composer, 'el' | 'focus' | 'handleKey' | 'restOn' | 'endComposition' | 'getState'> &
  Pick<AttachmentTray, 'add' | 'adopt'> & {
    read(): NoteDraft;
    /** Of everything it says in words, now. */
    messageHeight(): number;
    /** Hands the images over when the note is saved. */
    takeImages(): TakenImages;
  };

function tool(
  name: 'attach' | 'trash',
  label: string,
  title: string,
  tone?: 'danger',
): HTMLButtonElement {
  return h(
    'button',
    {
      type: 'button',
      class: 'composer-tool',
      'aria-label': label,
      title,
      ...(tone && { 'data-tone': tone }),
    },
    icon(name),
  );
}

/** The composer with reference images and a delete button, for one annotation. */
export function createNoteEditor(options: {
  comment: string;
  attachments: readonly SessionAsset[];
  limits: Readonly<AttachmentLimits>;
  strings: Strings;
  /** Existing annotations can be deleted. */
  isNew: boolean;
  /** Optional annotation badge number & snapped target tag for the compact top context strip. */
  context?: { seq?: number | null; target?: string | null };
  signal: AbortSignal;
  onHeightChange(): void;
  onSubmit(): void;
  onCancel(): void;
  onDelete(): void;
}): NoteEditor {
  const { signal, limits, strings } = options;
  const { note, images } = strings;
  const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  const attach = tool('attach', images.attach, images.attachTitle());
  const remove = tool('trash', note.remove, note.remove, 'danger');
  const number = new Intl.NumberFormat();
  const initialTrimmed = options.comment.trim();

  const tray = createAttachmentTray({
    initial: options.attachments,
    limits,
    strings: images,
    signal,
    onStep: (step) => composer.addStep(step),
    onChange: () => composer.refresh(),
  });
  const header =
    options.context && (options.context.seq != null || options.context.target)
      ? {
          ...(options.context.seq != null && { badge: String(options.context.seq) }),
          ...(options.context.target && { target: options.context.target }),
          hint: note.cancelHint,
        }
      : { hint: note.cancelHint };
  const composer = createComposer({
    text: options.comment,
    labels: {
      placeholder: note.placeholder,
      name: note.name,
      submit: note.save,
      submitText: note.saveShort,
      shortcutHint: note.shortcutHint,
      waiting: note.waiting,
      drop: note.drop,
    },
    header,
    limit: {
      max: MAX_NOTE_LENGTH,
      counter: (count, max) => note.counter(number.format(count), number.format(max)),
      tooLong: (count, max) => note.tooLong(number.format(count - max)),
    },
    // Disabled when empty on a new note, or unchanged on an existing note; emptying an existing note
    // still submits so `settleEditor` restores the previous text and explains how to delete.
    canSubmit: (text) =>
      tray.whenReady() ??
      (options.isNew
        ? text !== '' || !tray.isEmpty()
        : text !== initialTrimmed || tray.isChanged()),
    slots: {
      leading: [attach],
      trailing: options.isNew ? [] : [remove],
      below: [...tray.els, picker],
    },
    signal,
    onHeightChange: options.onHeightChange,
    onSubmit: options.onSubmit,
    onCancel: options.onCancel,
    onFiles: tray.add,
  });
  const { el, focus } = composer;
  el.classList.add('note');
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', note.group);

  remove.addEventListener('click', () => options.onDelete(), { signal });
  attach.addEventListener('click', () => picker.click(), { signal });
  picker.addEventListener(
    'change',
    () => {
      tray.add([...(picker.files ?? [])]);
      // Choosing the same file again must fire `change` again.
      picker.value = '';
      focus();
    },
    { signal },
  );
  picker.addEventListener('cancel', () => focus(), { signal });
  el.addEventListener(
    'click',
    (event) => {
      if (event.target instanceof Element && event.target.closest('.thumb-remove')) focus();
    },
    { signal },
  );

  return {
    el,
    focus,
    handleKey: composer.handleKey,
    restOn: composer.restOn,
    endComposition: composer.endComposition,
    getState: composer.getState,
    add: tray.add,
    adopt: tray.adopt,
    read() {
      const { text, isDirty, isTooLong } = composer.getState();
      const comment = text.trim();
      return {
        comment,
        isChanged: isDirty || tray.isChanged(),
        isEmpty: comment === '' && tray.isEmpty(),
        isTooLong,
      };
    },
    messageHeight: () =>
      [...el.querySelectorAll<HTMLElement>('.composer-status, .tray-note')].reduce(
        (sum, { offsetHeight }) => sum + offsetHeight,
        0,
      ),
    takeImages: tray.take,
  };
}
