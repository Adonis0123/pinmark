import type { Notice } from './capsule.js';
import { downloadBlob, writeClipboard } from './clipboard.js';
import { h, icon } from './dom.js';
import { keyLabel } from './keys.js';
import { focusUnlessElsewhere } from './layers.js';
import { describeError } from './messages.js';
import type { Picture } from './payload.js';
import { exportFilename } from './payload.js';
import type { Strings } from './strings.js';

/** The second click of a double click on "Copy" must not take the next step unseen. */
const DOUBLE_CLICK_MS = 400;

export type Handoff = {
  /** Replaces the content of the dialog. */
  nodes: Node[];
  focus(): void;
  /** Same as pressing the highlighted button. Call it from a key handler. */
  next(): void;
  /** Says something that is not about the copies, such as the history. */
  tell(notice: Notice | null): void;
};

/**
 * What follows once one half is in the clipboard: the other half, as a copy of its own. One mixed
 * copy would be shorter, but each target keeps only the half it likes and nobody can tell which one.
 */
export function createHandoff(options: {
  /** The half that is in the clipboard already. */
  first: 'text' | 'image';
  strings: Strings;
  text: string;
  picture: Picture;
  /** The picture as the preview showed it. */
  figure: HTMLElement;
  /** Reference images. They are saved together with the text, so with `text` first they are already. */
  references: ReadonlyArray<{ filename: string; blob: Blob }>;
  signal: AbortSignal;
  /**
   * The other half followed: the text was copied after the image, or the image was copied or
   * downloaded after the text. Called once.
   */
  onTaken(): void;
  onDone(): void;
}): Handoff {
  const { first, picture, signal, references, strings } = options;
  const words = strings.handoff;
  // `ClipboardItem` goes by the type of the blob itself.
  const canCopy = picture.blob.type === 'image/png';
  const next =
    first === 'image'
      ? words.textNext
      : canCopy
        ? words.imageNext(picture.numbered)
        : words.downloadNext(picture.numbered);

  const title = h('h2', { id: 'preview-title' }, icon('check'), h('span', {}, first === 'text' ? words.copied : words.imageCopied));
  const lead = h('p', { id: 'preview-lead' }, next);
  const problem = h('p', { class: 'problem', role: 'alert', hidden: true });
  const notices = h('div', { class: 'told', role: 'status', hidden: true });
  const status = h('span', { class: 'status', role: 'status' });
  const button = (label: string) =>
    h('button', { type: 'button', class: 'btn', 'aria-describedby': 'preview-lead' }, label);
  const copyImage = button(first === 'text' ? words.copyImage : words.copyImageAgain);
  const download = button(words.downloadImage);
  const copyText = button(first === 'text' ? words.copyTextAgain : words.copyText);
  const done = button(words.done);
  const saved = h(
    'p',
    { class: 'left-out', hidden: first === 'image' },
    words.files(references.map(({ filename }) => filename)),
  );

  /** The second half is taken along. */
  let taken = false;
  let holds: 'text' | 'image' = first;
  let run = 0;
  /** The write that holds the copy buttons. Two at once could land in either order. */
  let writing = 0;
  const openedAt = Date.now();

  const suggested = () => {
    if (taken) return done;
    if (first === 'image') return copyText;
    return canCopy ? copyImage : download;
  };
  function render(): void {
    for (const el of [copyImage, copyText, download, done]) {
      const isNext = el === suggested();
      el.classList.toggle('primary', isNext);
      el.title = isNext ? keyLabel('Enter') : '';
    }
  }
  function say(heading: string, detail: string): void {
    title.lastElementChild!.textContent = heading;
    lead.textContent = detail;
    render();
  }
  function showProblem(text: string | null): void {
    problem.hidden = text === null;
    problem.replaceChildren(...(text === null ? [] : [icon('alert'), text]));
  }

  /** Must be called synchronously from a click: it begins the clipboard write. */
  function copy(type: 'image/png' | 'text/plain', blob: Blob, onCopied: () => void): void {
    if (writing !== 0) return;
    const mine = ++run;
    writing = mine;
    showProblem(null);
    status.textContent = words.copying;
    const release = () => {
      if (writing !== mine) return;
      writing = 0;
      status.textContent = '';
    };
    writeClipboard(type, Promise.resolve(blob), () => {
      release();
      if (!signal.aborted) showProblem(strings.errors.stalled);
    }).then(
      () => {
        release();
        if (signal.aborted) return;
        // Also when a later one is through already: the last to land is what the clipboard holds.
        showProblem(null);
        onCopied();
      },
      (error: unknown) => {
        release();
        if (mine === run && !signal.aborted) showProblem(describeError(error, strings));
      },
    );
  }

  const onClick = (el: HTMLElement, act: () => void) =>
    el.addEventListener(
      'click',
      () => {
        if (Date.now() - openedAt >= DOUBLE_CLICK_MS) act();
      },
      { signal },
    );
  /** True the first time that the picture follows the text. */
  function takesPicture(): boolean {
    const isNew = first === 'text' && !taken;
    if (isNew) taken = true;
    return isNew;
  }
  onClick(copyImage, () =>
    copy('image/png', picture.blob, () => {
      const replaced = holds === 'text';
      const isNew = takesPicture();
      holds = 'image';
      say(
        words.imageFollowed,
        taken && replaced ? words.replacedText : taken ? '' : next,
      );
      if (isNew) options.onTaken();
    }),
  );
  onClick(download, () => {
    downloadBlob(picture.blob, exportFilename(picture.numbered ? 'annotated' : 'screenshot', picture.mime));
    const isNew = takesPicture();
    // Not taken means that the image came first, so that is what the clipboard holds.
    const held = holds === 'text' ? words.holdsText : words.holdsImage;
    say(words.imageDownloaded, taken ? held : words.holdsImageTextNext);
    if (isNew) options.onTaken();
  });
  onClick(copyText, () =>
    copy('text/plain', new Blob([options.text], { type: 'text/plain' }), () => {
      const isNew = first === 'image' && !taken;
      holds = 'text';
      if (isNew) {
        taken = true;
        for (const { blob, filename } of references) downloadBlob(blob, filename);
        saved.hidden = false;
      }
      say(
        first === 'text' ? words.textCopied : words.textFollowed,
        taken ? words.replacedImage : next,
      );
      if (isNew) options.onTaken();
    }),
  );
  onClick(done, options.onDone);
  render();

  return {
    nodes: [
      h('header', { role: 'status' }, title, lead),
      h(
        'div',
        { class: 'payload handoff' },
        options.figure,
        h('div', { class: 'actions' }, first === 'image' ? copyText : canCopy && copyImage, download),
        references.length > 0 && saved,
      ),
      problem,
      notices,
      h('footer', {}, first === 'image' ? copyImage : copyText, status, done),
    ],
    focus: () => focusUnlessElsewhere(suggested()),
    next: () => suggested().click(),
    tell: (notice) => {
      notices.hidden = notice === null;
      notices.replaceChildren();
      if (!notice) return;
      const { tone, text, action } = notice;
      notices.dataset.tone = tone;
      const act = action ? h('button', { type: 'button', class: 'btn' }, action.label) : null;
      act?.addEventListener('click', () => action?.run(), { signal });
      const lead = tone === 'error' ? icon('alert') : h('span', { class: 'spinner', 'aria-hidden': 'true' });
      notices.append(lead, h('p', {}, text), ...(act ? [act] : []));
    },
  };
}
