import type { AttachmentLimits, SessionAsset } from '@ua/core';
import { createAttachment, readImageMime } from '@ua/core';
import { h, icon, iconButton } from './dom.js';
import type { Strings } from './strings.js';
import type { Step } from './undo-order.js';

export { stringsFor } from './strings.js';
export { TRAY_CSS } from './tray-styles.js';

const MEGABYTE = 1024 * 1024;
const megabytes = (bytes: number) => `${Number((bytes / MEGABYTE).toFixed(1))} MB`;

/** What the user submitted. Images still being decoded follow through their promises, in order. */
export type TakenImages = {
  ready: SessionAsset[];
  /** Null when the image turned out to be unreadable. */
  pending: Array<Promise<SessionAsset | null>>;
};

export type AttachmentTray = {
  /** For the `below` slot of a composer: the strip, its messages and the larger view. */
  els: HTMLElement[];
  add(files: readonly Blob[]): void;
  /** Shows an image that reached the annotation from elsewhere. Not an undo step. */
  adopt(asset: SessionAsset): void;
  isEmpty(): boolean;
  isChanged(): boolean;
  /** Null when every image is ready, else whether all of them turned out to be usable. */
  whenReady(): Promise<boolean> | null;
  /** Hands the images over. The ones still being decoded go on after the tray is gone. */
  take(): TakenImages;
};

type Slot = {
  source: Blob;
  asset: SessionAsset | null;
  ready: Promise<SessionAsset | null>;
  el: HTMLElement;
  img: HTMLImageElement;
  open: HTMLButtonElement;
  remove: HTMLButtonElement;
  url: string | null;
  /** What messages call it. Never stored. */
  name: string;
};
type Change = { before: Slot[]; after: Slot[] };

function describeTypes({ mimeTypes }: AttachmentLimits, { comma, or }: Strings['images']): string {
  const names = mimeTypes.map((mime) => mime.replace('image/', '').toUpperCase());
  const last = names.pop() ?? '';
  return names.length > 0 ? `${names.join(comma)}${or}${last}` : last;
}

/** Browsers give this name to every image from the clipboard. */
const NAMELESS = /^(image|blob)?(\.\w+)?$/i;
const NAME_LENGTH = 30;
const NAMES = 3;

/** For the screen only. `index` is the place that the image has or would have had. */
function nameOf(file: Blob, index: number, words: Strings['images']): string {
  const name = (file instanceof File ? file.name : '').replace(/\p{C}/gu, '').trim();
  if (NAMELESS.test(name)) return words.nameless(index);
  const letters = [...name];
  // The end tells files of a series apart.
  const short = [...letters.slice(0, NAME_LENGTH / 2), '…', ...letters.slice(-NAME_LENGTH / 2)];
  return words.file((letters.length > NAME_LENGTH ? short : letters).join(''));
}
function listNames(names: readonly string[], words: Strings['images']): string {
  const shown = names.length > NAMES ? names.slice(0, NAMES - 1) : [...names];
  return words.files(shown, names.length - shown.length);
}

type Cause = 'wrongType' | 'tooMany' | 'tooLarge' | 'unreadable';
const describe = (
  cause: Cause,
  names: readonly string[],
  limits: AttachmentLimits,
  words: Strings['images'],
): string =>
  words[cause](
    listNames(names, words),
    names.length,
    {
      wrongType: describeTypes(limits, words),
      tooMany: String(limits.maxPerItem),
      tooLarge: megabytes(limits.maxBytes),
      unreadable: '',
    }[cause],
  );

export const wrongType = (
  limits: AttachmentLimits,
  words: Strings['images'],
  files: readonly Blob[],
): string =>
  describe('wrongType', files.map((file, i) => nameOf(file, i + 1, words)), limits, words);

const SHRINK_STEPS = [
  { scale: 1, quality: 0.92 },
  { scale: 0.6, quality: 0.85 },
];

/**
 * A smaller copy, or null. JPEG because encoding takes a tenth of the time that WebP needs for a
 * 5K screenshot. White goes below, since JPEG would turn transparent parts black.
 */
async function shrink(img: HTMLImageElement, limits: AttachmentLimits): Promise<Blob | null> {
  if (!limits.mimeTypes.includes('image/jpeg')) return null;
  for (const { scale, quality } of SHRINK_STEPS) {
    const canvas = h('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality),
    );
    if (blob && blob.size <= limits.maxBytes) return blob;
  }
  return null;
}

/** Reference images of the comment being edited. Nothing reaches the session before `take`. */
export function createAttachmentTray(options: {
  initial: readonly SessionAsset[];
  limits: Readonly<AttachmentLimits>;
  strings: Strings['images'];
  signal: AbortSignal;
  /** The user added or removed images. Undoing it is up to the receiver. */
  onStep(step: Step): void;
  /** There are other images or messages, or an image has become ready. Not called for `initial`. */
  onChange(): void;
}): AttachmentTray {
  const { limits, signal, onChange } = options;
  const words = options.strings;
  const strip = h('ul', { class: 'thumbs', 'aria-label': words.list, hidden: true });
  const message = h('p', { class: 'tray-note', role: 'status', hidden: true });
  const viewed = h('img', { alt: '' });
  const closeView = h('button', { type: 'button', 'aria-label': words.closeView, title: words.closeView }, icon('close'));
  const view = h('dialog', { class: 'image-view' }, viewed, closeView);
  let slots: Slot[] = [];
  const changes: Change[] = [];
  let taken = false;
  let mounted = false;

  /** Names by what went wrong with them since the user last did something. */
  const problems = new Map<Cause, string[]>();
  function say(info: string | null = null): void {
    const lines = [...problems].map(([cause, names]) => describe(cause, names, limits, words));
    message.dataset.tone = lines.length > 0 ? 'error' : 'info';
    // A problem matters more.
    if (info !== null && lines.length === 0) lines.push(info);
    message.hidden = lines.length === 0;
    message.replaceChildren(...lines.map((line) => h('span', {}, line)));
    if (mounted) onChange();
  }
  function report(cause: Cause, names: readonly string[]): void {
    if (names.length === 0) return;
    problems.set(cause, [...(problems.get(cause) ?? []), ...names]);
    say();
  }
  function forgetProblems(): void {
    problems.clear();
    say();
  }

  view.addEventListener(
    'click',
    (event) => {
      if (event.target !== viewed) view.close();
    },
    { signal },
  );

  function hide(slot: Slot): void {
    if (slot.url !== null) URL.revokeObjectURL(slot.url);
    slot.url = null;
  }

  async function load(slot: Slot, url: string): Promise<SessionAsset | null> {
    const isCurrent = () => slot.url === url;
    const { source, img } = slot;
    try {
      await img.decode();
      if (isCurrent()) slot.el.dataset.state = 'preparing';
      // Browsers take the type from the file extension, which is often wrong for renamed files.
      const mime = await readImageMime(source);
      if (!isCurrent()) return null;
      let blob = source;
      if (mime !== null && mime !== source.type && limits.mimeTypes.includes(mime)) {
        blob = new Blob([source], { type: mime });
      }
      if (blob.size > limits.maxBytes) {
        const smaller = blob.type === 'image/gif' ? null : await shrink(img, limits);
        if (!isCurrent()) return null;
        if (!smaller) {
          give(slot, 'tooLarge');
          return null;
        }
        blob = smaller;
        if (message.hidden) say(words.smaller(megabytes(source.size), megabytes(blob.size)));
      }
      if (!isCurrent()) return null;
      const size = img.naturalWidth > 0 && { w: img.naturalWidth, h: img.naturalHeight };
      const asset = await createAttachment({ blob, ...(size || {}) }, { attachmentLimits: limits });
      if (!isCurrent()) return null;
      slot.asset = asset;
      slot.el.dataset.state = 'ready';
      onChange();
      return slot.asset;
    } catch {
      if (isCurrent()) give(slot, 'unreadable');
      return null;
    }
  }

  /** Gives an image up. It leaves the undo steps too, because bringing it back cannot work. */
  function give(slot: Slot, cause: Cause): void {
    if (taken) return;
    const without = (list: Slot[]) => list.filter((other) => other !== slot);
    for (const change of changes) {
      change.before = without(change.before);
      change.after = without(change.after);
    }
    // Beside what is said about others of the same paste.
    report(cause, [slot.name]);
    show(without(slots));
  }

  function createSlot(source: Blob, asset: SessionAsset | null, name = ''): Slot {
    const img = h('img', { alt: '', draggable: 'false' });
    const open = h('button', { type: 'button', class: 'thumb-open', 'aria-haspopup': 'dialog' }, img);
    const remove = iconButton('close', '', { class: 'thumb-remove' });
    const el = h('li', { class: 'thumb', 'data-state': asset ? 'ready' : 'loading' }, open, remove);
    const slot: Slot = { source, asset, ready: Promise.resolve(asset), el, img, open, remove, url: null, name };
    open.addEventListener(
      'click',
      () => {
        if (slot.url === null) return;
        viewed.src = slot.url;
        view.setAttribute('aria-label', open.getAttribute('aria-label') ?? '');
        view.showModal();
      },
      { signal },
    );
    remove.addEventListener(
      'click',
      () => {
        forgetProblems();
        change(slots.filter((other) => other !== slot));
      },
      { signal },
    );
    return slot;
  }

  /** The one place that touches the strip. Images that move up slide there. */
  function show(next: Slot[]): void {
    const lefts = new Map(slots.map(({ el }) => [el, el.offsetLeft]));
    for (const slot of slots) {
      if (next.includes(slot)) continue;
      hide(slot);
      slot.el.remove();
    }
    slots = next;
    strip.hidden = slots.length === 0;
    slots.forEach((slot, i) => {
      if (strip.children[i] !== slot.el) strip.insertBefore(slot.el, strip.children[i] ?? null);
      slot.open.setAttribute('aria-label', words.open(i + 1, slots.length));
      slot.remove.setAttribute('aria-label', words.remove(i + 1));
      slot.remove.title = words.remove(i + 1);
      if (slot.url === null) {
        slot.url = URL.createObjectURL(slot.source);
        slot.img.src = slot.url;
        if (!slot.asset) slot.ready = load(slot, slot.url);
      }
    });
    if (!mounted) return;
    onChange();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const { el } of slots) {
      const shift = (lefts.get(el) ?? el.offsetLeft) - el.offsetLeft;
      if (shift === 0) continue;
      el.animate?.([{ transform: `translateX(${shift}px)` }, { transform: 'none' }], {
        duration: 160,
        easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)',
      });
    }
  }

  function change(after: Slot[]): void {
    const own: Change = { before: slots, after };
    changes.push(own);
    const go = (side: keyof Change) => () => {
      forgetProblems();
      show(own[side]);
    };
    options.onStep({
      undo: go('before'),
      redo: go('after'),
      isVoid: () => own.before.length === own.after.length,
    });
    show(after);
  }

  signal.addEventListener(
    'abort',
    () => {
      for (const slot of slots) {
        // A submitted image is still being decoded from its URL.
        if (taken && !slot.asset) void slot.ready.finally(() => hide(slot));
        else hide(slot);
      }
    },
    { once: true },
  );
  const given = options.initial.map((asset) => createSlot(asset.blob, asset));
  if (given.length > 0) show(given);
  mounted = true;

  return {
    els: [strip, message, view],
    add(files) {
      const named = files.map((file, i) => ({ file, name: nameOf(file, slots.length + i + 1, words) }));
      const isUsable = ({ file }: { file: Blob }) => limits.mimeTypes.includes(file.type);
      const usable = named.filter(isUsable);
      const room = Math.max(0, limits.maxPerItem - slots.length);
      const added = usable.slice(0, room);
      const names = (list: typeof named) => list.map(({ name }) => name);
      forgetProblems();
      report('wrongType', names(named.filter((entry) => !isUsable(entry))));
      report('tooMany', names(usable.slice(room)));
      if (added.length === 0) return;
      change([...slots, ...added.map(({ file, name }) => createSlot(file, null, name))]);
      strip.scrollLeft = strip.scrollWidth;
    },
    adopt(asset) {
      const slot = createSlot(asset.blob, asset);
      // It belongs to the saved annotation, so no undo step may take it away.
      given.push(slot);
      for (const change of changes) {
        change.before = [...change.before, slot];
        change.after = [...change.after, slot];
      }
      show([...slots, slot]);
    },
    isEmpty: () => slots.length === 0,
    isChanged: () => slots.length !== given.length || slots.some((slot, i) => slot !== given[i]),
    whenReady() {
      if (slots.every(({ asset }) => asset !== null)) return null;
      return Promise.all(slots.map(({ ready }) => ready)).then((all) => all.every(Boolean));
    },
    take() {
      taken = true;
      const firstPending = slots.findIndex(({ asset }) => asset === null);
      const split = firstPending === -1 ? slots.length : firstPending;
      return {
        ready: slots.slice(0, split).flatMap(({ asset }) => asset ?? []),
        pending: slots.slice(split).map(({ ready }) => ready),
      };
    },
  };
}
