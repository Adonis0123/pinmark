import type { AnnotationSession, ImageAsset, OutputPayload, PluginHost, PreparedOutput } from '@ua/core';
import type { Notice } from './capsule.js';
import { h, icon, setAttr } from './dom.js';
import type { Handoff } from './handoff.js';
import { createHandoff } from './handoff.js';
import { keyLabel } from './keys.js';
import { focusUnlessElsewhere } from './layers.js';
import { describeError, outOfReach } from './messages.js';
import type { Missing, Picture, TextStep } from './payload.js';
import {
  attachmentsOf,
  hasImage,
  nameOf,
  pictureLeftBehind,
  textLeftBehind,
  textOf,
} from './payload.js';
import type { Strings } from './strings.js';
import { ownWords, recipientOf, wordingFor } from './wording.js';

const STALL_MS = 5000;

type Track = (blob: Blob) => string;

const showPicture = (blob: Blob, caption: string, track: Track) =>
  h('figure', {}, h('img', { src: track(blob), alt: caption }), h('figcaption', {}, caption));

function renderPayload(payload: OutputPayload, track: Track, strings: Strings): Node[] {
  const words = strings.preview;
  const picture = (blob: Blob, caption: string) => showPicture(blob, caption, track);
  // Captions are the names in the text: `ref-<annotation>-<number>`.
  const references = attachmentsOf(payload);
  const attached =
    references.length > 0
      ? [
          h('h3', {}, strings.images.list),
          h(
            'div',
            { class: 'crops references' },
            ...references.map(({ blob, filename }) => picture(blob, filename)),
          ),
        ]
      : [];
  const asset = (image: ImageAsset, caption: string) =>
    image.kind === 'blob'
      ? picture(image.blob, caption)
      : h('figure', {}, h('figcaption', {}, words.asLink(caption, image.url)));
  switch (payload.kind) {
    case 'text':
      return [h('pre', { class: 'prose' }, payload.text)];
    case 'image':
      return [asset(payload.image, payload.filename)];
    case 'bundle':
      return [
        ...(payload.annotatedPng ? [picture(payload.annotatedPng, words.numbered)] : []),
        ...(payload.cleanAsset ? [asset(payload.cleanAsset, words.image)] : []),
        ...(payload.crops && payload.crops.length > 0
          ? [
              h(
                'div',
                { class: 'crops' },
                ...payload.crops.map((crop) => picture(crop.blob, words.detail(crop.seq))),
              ),
            ]
          : []),
        ...attached,
        ...(payload.text ? [h('pre', { class: 'prose' }, payload.text)] : []),
      ];
    case 'multipart':
      return [
        ...payload.files
          .filter((file) => file.assetId === undefined)
          .map((file) => picture(file.blob, `${file.field}: ${file.filename}`)),
        ...attached,
        h('pre', {}, JSON.stringify(payload.metadata, null, 2)),
      ];
    case 'json': {
      const formatted = JSON.stringify(payload.data, null, 2);
      const bytes = new TextEncoder().encode(formatted).byteLength;
      const size =
        strings.language === 'zh'
          ? bytes < 1024
            ? `${bytes} 字节`
            : `${(bytes / 1024).toFixed(1)} 千字节`
          : bytes < 1024
            ? `${bytes} B`
            : `${(bytes / 1024).toFixed(1)} KB`;
      const count = Array.isArray(payload.data.annotations)
        ? payload.data.annotations.length
        : null;
      const parts = [
        payload.filename,
        ...(count !== null
          ? [
              strings.language === 'zh'
                ? `${count} 条标注`
                : `${count} ${count === 1 ? 'annotation' : 'annotations'}`,
            ]
          : []),
        size,
      ];
      return [
        h('p', { class: 'left-out json-summary' }, parts.join(' · ')),
        h('pre', { class: 'json-preview' }, formatted),
      ];
    }
  }
}

/** A payload that is ready to go, with the half that has to follow in a step of its own. */
type Ready = {
  output: PreparedOutput;
  outgoing: OutputPayload;
  /** What is left behind by the delivery itself: also the half that follows in its own step. */
  missing: Missing | null;
  /** What still is left behind once that half was taken too. */
  missingInTheEnd: Missing | null;
  /** The output made a picture, did not send it, and no export can give it either. */
  withoutImage: boolean;
  next: { picture: Picture; figure: HTMLElement; text: TextStep | null } | null;
};

export type SendPreview = {
  el: HTMLElement;
  focus(): void;
  /** Same as pressing the highlighted button. Call it from a key handler. */
  confirm(): void;
  /** Tells the user something after the delivery, while the next step is still on screen. */
  tell(notice: Notice | null): void;
  /** A delivery is running. It may have arrived already, so nothing may leave or repeat it. */
  isBusy(): boolean;
  close(): void;
};

/**
 * Shows what the output sends of the redacted payload, then delivers that payload. The images on
 * screen are the blobs that leave the page, because both come from one `prepareOutput` call. The
 * same holds for the half that the clipboard could not take together with the other one.
 */
export function createSendPreview(options: {
  pluginHost: PluginHost;
  strings: Strings;
  /** Read once `ready` settles. The layer below is locked while the preview is open. */
  getSession(outputId: string): AnnotationSession;
  outputId: string;
  /** Lets running enrichment finish, so the preview shows its results. */
  ready: Promise<unknown>;
  signal: AbortSignal;
  /** Set when part of the picture could not be searched. Opens the tool that hides areas. */
  onRedact: (() => void) | null;
  /** What the user added that this payload does not contain. */
  missingFrom(outgoing: OutputPayload): Missing | null;
  /** An export of the menu can give the picture, so a delivery without it has not sent all there is. */
  canExportPicture(): boolean;
  onOutputChange(id: string): void;
  /** The picture cannot be had, and trying again does not help. */
  onOutOfReach(error: unknown): void;
  onCancel(): void;
  /**
   * With `staysOpen` the other half is still to be taken along, and `onDone` follows. Called again
   * once that half has followed. Nothing is sent as long as `missing` names something.
   * `withoutImage`: the output kept its picture back and nothing else here could give it.
   */
  onSent(staysOpen: boolean, missing: Missing | null, withoutImage: boolean): void;
  onDone(): void;
}): SendPreview {
  const { pluginHost, strings } = options;
  const own = strings.preview;
  const life = new AbortController();
  const signal = AbortSignal.any([options.signal, life.signal]);
  const urls: string[] = [];
  const track = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    urls.push(url);
    return url;
  };
  const releaseUrls = () => urls.splice(0).forEach((url) => URL.revokeObjectURL(url));

  let outputId = options.outputId;
  let prepared: Ready | null = null;
  let handoff: Handoff | null = null;
  /** Set while a delivery runs. */
  let sending: AbortController | null = null;
  let run = 0;

  const outputs = pluginHost.list('output');
  const chosen = () => outputs.find(({ id }) => id === outputId);
  const wording = () => wordingFor(chosen()?.delivery?.(), strings);
  const select = h('select', { id: 'output' });
  for (const output of outputs) {
    const option = h('option', { value: output.id }, ownWords(output.labels, strings) ?? output.label);
    option.selected = output.id === outputId;
    select.append(option);
  }
  const body = h('div', { class: 'payload', tabindex: 0, role: 'region', 'aria-label': own.content });
  /** Overlay scrollbars stay hidden until used, so cut-off content needs a sign of its own. */
  const markOverflow = () =>
    setAttr(body, 'data-more', body.scrollHeight - body.scrollTop - body.clientHeight > 1);
  body.addEventListener('scroll', markOverflow, { passive: true, signal });
  window.addEventListener('resize', markOverflow, { signal });
  const problem = h('p', { class: 'problem', role: 'alert', hidden: true });
  const status = h('span', { class: 'status', role: 'status' });
  const cancel = h('button', { type: 'button', class: 'btn' }, own.back);
  const confirm = h('button', { type: 'button', class: 'btn primary', disabled: true, title: keyLabel('Enter') });
  const title = h('h2', { id: 'preview-title' });
  const promise = h('p');
  const recipient = h('p', { id: 'preview-recipient', class: 'recipient', hidden: true });
  const selectLabel = h('label', { for: 'output' });
  const { onRedact } = options;
  const redact = h('button', { type: 'button', class: 'btn' }, strings.toolbar.blackOut);
  if (onRedact) redact.addEventListener('click', () => onRedact(), { signal });
  const card = h(
    'section',
    { class: 'preview float', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'preview-title', 'aria-describedby': 'preview-recipient', tabindex: -1 },
    h(
      'header',
      {},
      title,
      promise,
      recipient,
      outputs.length > 1 &&
        h('div', { class: 'field' }, selectLabel, h('div', { class: 'select' }, select, icon('chevron'))),
    ),
    onRedact && h('div', { class: 'unchecked' }, h('p', {}, strings.errors.unchecked), redact),
    body,
    problem,
    h('footer', {}, status, cancel, confirm),
  );
  const el = h('div', { class: 'scrim' }, card);

  function showProblem(error: unknown | null): void {
    problem.hidden = error === null;
    problem.replaceChildren();
    if (error === null) return;
    const pixelsMissing = options.getSession(outputId).frames[0]?.asset.kind === 'url';
    const delivery = chosen()?.delivery?.();
    problem.append(icon('alert'), describeError(error, strings, { pixelsMissing, delivery }));
    markOverflow();
  }

  async function prepare(): Promise<void> {
    const mine = ++run;
    prepared = null;
    const words = wording();
    title.textContent = words.title;
    promise.textContent = words.promise;
    const address = recipientOf(chosen()?.delivery?.());
    recipient.hidden = address === undefined;
    recipient.replaceChildren(...(address ? [own.goesTo[0], h('b', {}, address), own.goesTo[1]] : []));
    selectLabel.textContent = words.as;
    confirm.disabled = true;
    confirm.textContent = words.confirm;
    showProblem(null);
    releaseUrls();
    status.textContent = own.preparing;
    body.setAttribute('aria-busy', 'true');
    const block = (height: number) => {
      const bar = h('div', { class: 'skeleton' });
      bar.style.height = `${height}px`;
      bar.style.marginBottom = '12px';
      return bar;
    };
    body.replaceChildren(block(180), block(72));
    try {
      await options.ready;
      const session = options.getSession(outputId);
      const result = await pluginHost.prepareOutput(outputId, session, { signal });
      if (mine !== run || signal.aborted) return;
      const outgoing = chosen()?.outgoing?.(result.payload) ?? result.payload;
      const left = options.missingFrom(outgoing);
      let content = renderPayload(outgoing, track, strings);
      const picture = pictureLeftBehind(result.payload, outgoing);
      const isCopied = chosen()?.delivery?.() === 'clipboard';
      const text = isCopied ? textLeftBehind(result.payload, outgoing) : null;
      let next: Ready['next'] = null;
      /** The picture could be had and goes neither along nor in a step of its own. */
      let pictureStays = false;
      let withoutImage = false;
      if (text) {
        const figure = showPicture(text.image, own.numbered, track);
        next = { picture: { blob: text.image, mime: 'image/png', numbered: true }, figure, text };
        const { attachments } = text;
        const rest = renderPayload({ kind: 'bundle', text: text.text, attachments }, track, strings);
        content = [h('p', { class: 'left-out' }, own.imageFirst), figure, ...rest];
      } else if (picture && isCopied) {
        const caption = picture.numbered ? own.numbered : own.image;
        next = { picture, figure: showPicture(picture.blob, caption, track), text: null };
        content.unshift(h('p', { class: 'left-out' }, own.textFirst), next.figure);
      } else if (!hasImage(outgoing) && outgoing.kind !== 'json') {
        const isLinked = session.frames[0]?.asset.kind === 'url';
        const problem = chosen()?.imageProblem?.();
        const lost = outOfReach(problem, strings);
        // An output that names a problem has tried and cannot give the picture here. A link is no
        // proof that the pixels can be read. Neither picture is waited for, and none is that no
        // export could give: the session would never end.
        const canExport = options.canExportPicture();
        const onOffer = problem === undefined && !isLinked;
        pictureStays = !lost && canExport && (picture !== null || onOffer);
        withoutImage = !lost && !canExport && picture !== null;
        if (lost) {
          options.onOutOfReach(problem);
          content.unshift(h('p', { class: 'left-out' }, words.imageLeftOut(lost.reason)));
        } else if (pictureStays || hasImage(result.payload) || isLinked) {
          const note = attachmentsOf(outgoing).length > 0 ? words.onlyReferences : words.imageStays;
          content.unshift(h('p', { class: 'left-out' }, note));
        } else if (outgoing.kind !== 'multipart') {
          content.unshift(h('p', { class: 'left-out' }, own.noImage));
        }
      }
      const whole = text ? options.missingFrom({ kind: 'bundle', ...text }) : left;
      const stays: Missing | null = pictureStays ? { what: 'image', follows: false } : null;
      const missingInTheEnd = whole ?? stays;
      // After the text alone, the picture of the next step is what has not left yet.
      const follows = next !== null && text === null;
      const missing = left ?? (follows ? { what: 'image', follows } : stays);
      if (missingInTheEnd?.what === 'annotations') {
        content.unshift(h('p', { class: 'left-out' }, own.annotationsStay));
      } else if (missingInTheEnd?.what === 'comments') {
        content.unshift(h('p', { class: 'left-out' }, words.someStay(nameOf(missingInTheEnd, strings))));
      }
      const dropsReferences =
        !text && attachmentsOf(result.payload).length > 0 && attachmentsOf(outgoing).length === 0;
      if (missingInTheEnd?.what === 'references' && missingInTheEnd.count < missingInTheEnd.total) {
        content.unshift(h('p', { class: 'left-out' }, words.someStay(nameOf(missingInTheEnd, strings))));
      } else if (missingInTheEnd?.what === 'references' || dropsReferences) {
        content.unshift(h('p', { class: 'left-out' }, words.referencesStay));
      }
      // Decoded first, so the text below the images does not jump.
      const images = content.flatMap((node) =>
        node instanceof Element ? [...node.querySelectorAll('img')] : [],
      );
      await Promise.allSettled(images.map((image) => image.decode?.()));
      if (mine !== run || signal.aborted) return;
      prepared = { output: result, outgoing, missing, missingInTheEnd, withoutImage, next };
      body.replaceChildren(...content);
      markOverflow();
      confirm.disabled = false;
    } catch (error) {
      if (mine !== run || signal.aborted) return;
      body.replaceChildren();
      showProblem(error);
      if (outOfReach(error, strings)) return options.onOutOfReach(error);
      confirm.textContent = own.retry;
      confirm.disabled = false;
    } finally {
      if (mine === run) {
        status.textContent = '';
        body.removeAttribute('aria-busy');
      }
    }
  }

  function handOver({ outgoing, next, missingInTheEnd, withoutImage }: Ready): boolean {
    if (!next) return false;
    const { figure, picture, text } = next;
    const top = figure.getBoundingClientRect().top;
    // Only the words change: the dialog keeps its size and the picture its place.
    card.style.height = `${card.offsetHeight}px`;
    handoff = createHandoff({
      first: text ? 'image' : 'text',
      strings,
      figure,
      picture,
      text: text ? text.text : textOf(outgoing),
      references: text ? text.attachments : attachmentsOf(outgoing),
      signal,
      onTaken: () => options.onSent(true, missingInTheEnd, withoutImage),
      onDone: options.onDone,
    });
    card.replaceChildren(...handoff.nodes);
    const header = card.querySelector('header')!;
    header.style.minHeight = `${header.offsetHeight}px`;
    // Room and not a margin: the styles let it give way where the dialog is short.
    const held = Math.max(0, top - figure.getBoundingClientRect().top);
    figure.parentElement!.style.setProperty('--held', `${held}px`);
    handoff.focus();
    return true;
  }

  function deliver(ready: Ready): void {
    // No `await` before this call: outputs may write to the clipboard and need the click.
    const attempt = new AbortController();
    const work = pluginHost.deliverOutput(ready.output, {
      signal: AbortSignal.any([signal, attempt.signal]),
    });
    const words = wording();
    sending = attempt;
    confirm.disabled = cancel.disabled = select.disabled = redact.disabled = true;
    // In the status line: a longer button label would push the one beside it away.
    status.textContent = words.busy;
    showProblem(null);
    const stalled = setTimeout(() => {
      status.textContent = words.slow;
      // Nobody may be locked in by a delivery that never settles.
      cancel.textContent = own.stopWaiting;
      cancel.disabled = false;
    }, STALL_MS);
    work
      .then(
        () => {
          if (signal.aborted) return;
          options.onSent(handOver(ready), ready.missing, ready.withoutImage);
        },
        (error: unknown) => {
          if (signal.aborted) return;
          if (attempt.signal.aborted) {
            problem.replaceChildren(icon('alert'), words.stopped);
            problem.hidden = false;
            markOverflow();
          } else showProblem(error);
          confirm.textContent = own.retry;
          confirm.disabled = select.disabled = redact.disabled = false;
          focusUnlessElsewhere(confirm);
        },
      )
      .finally(() => {
        sending = null;
        clearTimeout(stalled);
        status.textContent = '';
        cancel.textContent = own.back;
        cancel.disabled = false;
      });
  }

  const proceed = () => {
    if (handoff) return handoff.next();
    if (sending || confirm.disabled) return;
    if (prepared) deliver(prepared);
    else void prepare();
  };
  confirm.addEventListener('click', proceed, { signal });
  cancel.addEventListener('click', () => (sending ? sending.abort() : options.onCancel()), { signal });
  select.addEventListener(
    'change',
    () => {
      outputId = select.value;
      options.onOutputChange(outputId);
      void prepare();
    },
    { signal },
  );
  void prepare();

  return {
    el,
    focus: () => card.focus({ preventScroll: true }),
    confirm: proceed,
    tell: (notice) => handoff?.tell(notice),
    isBusy: () => sending !== null,
    close: () => {
      life.abort();
      releaseUrls();
      el.remove();
    },
  };
}
