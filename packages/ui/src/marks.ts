import type { AnnotationSession, BBoxPct, MediaLayout, Rect } from '@ua/core';
import { bboxPctToClientRect, computeVisibleMediaRect, pctToClientPoint } from '@ua/core';
import { h, icon, iconButton, setAttr } from './dom.js';
import type { Size } from './layout.js';
import type { Strings } from './strings.js';

const PIN = 28;

/** Key of the pin or box that has no comment yet. */
export const DRAFT = 'draft';

export type MarkShape = AnnotationSession['items'][number]['shape'];
export type Mark = {
  key: string;
  shape: MarkShape;
  seq: number | null;
  comment: string;
  /** Number of reference images. */
  images: number;
  /** Without an entrance. */
  isInstant?: boolean;
};

export type MarksState = {
  marks: readonly Mark[];
  masks: readonly BBoxPct[];
  masksEditable: boolean;
  /** False lets drags of the other tools start on top of a pin. */
  selectable: boolean;
  selected: string | null;
  crop: BBoxPct | null;
  layout: MediaLayout | null;
  viewport: Size;
  /** Client position of the layer, normally 0,0. */
  origin: { x: number; y: number };
};

export type MarksLayer = {
  el: HTMLElement;
  update(state: MarksState): void;
  /** A saved draft keeps its element, so the pin does not play its entrance again. */
  rename(from: string, to: string): void;
  /** False when that pin is not visible. */
  focus(key: string): boolean;
  /** Confirms on the pin itself that its note was saved. */
  press(key: string): void;
};

function moveTo(el: HTMLElement, x: number, y: number): void {
  el.style.transform = `translate(${x}px, ${y}px)`;
}

function fitTo(el: HTMLElement, rect: Rect): void {
  moveTo(el, rect.x, rect.y);
  el.style.width = `${rect.w}px`;
  el.style.height = `${rect.h}px`;
}

/** Point the bubble tail touches: the pin itself, or the top left corner of a box. */
export function anchorRect(shape: MarkShape, layout: MediaLayout): Rect {
  if (shape.kind === 'box') return bboxPctToClientRect(shape.bboxPct, layout);
  const { x, y } = pctToClientPoint(shape.pointPct, layout);
  return { x, y: y - PIN, w: PIN, h: PIN };
}

/** The numbered badge. At the right and the top edge it flips inward. */
function badgeAt(tip: { x: number; y: number }, viewport: Size): Rect {
  const x = tip.x + PIN > viewport.w ? tip.x - PIN : tip.x;
  return { x, y: tip.y - PIN < 0 ? tip.y : tip.y - PIN, w: PIN, h: PIN };
}

/** Everything a note must not cover, and the badge alone. */
export function markBounds(
  shape: MarkShape,
  layout: MediaLayout,
  viewport: Size,
): { all: Rect; badge: Rect } {
  const rect = anchorRect(shape, layout);
  if (shape.kind === 'pin') {
    const badge = badgeAt({ x: rect.x, y: rect.y + PIN }, viewport);
    return { all: badge, badge };
  }
  const badge = badgeAt(rect, viewport);
  const x = Math.min(rect.x, badge.x);
  const y = Math.min(rect.y, badge.y);
  const w = Math.max(rect.x + rect.w, badge.x + PIN) - x;
  return { all: { x, y, w, h: Math.max(rect.y + rect.h, badge.y + PIN) - y }, badge };
}

/** Enough for what fits into the hint, however long the note is. */
const HINT_LENGTH = 160;
const NAME_LENGTH = 240;
/** The hint at its widest, with the gap to the pin. */
const HINT_WIDTH = 276;

const shorten = (text: string, length: number): string =>
  text.length > length ? `${text.slice(0, length).trimEnd()}…` : text;

export function createMarksLayer(options: {
  signal: AbortSignal;
  strings: Strings;
  onSelect(key: string, isKeyboard: boolean): void;
  /** Delete or Backspace on a focused pin. */
  onRemove(key: string): void;
  onRemoveMask(index: number): void;
}): MarksLayer {
  const { signal } = options;
  const words = options.strings.pins;
  const maskLayer = h('div');
  const cropClip = h('div', { class: 'crop-clip', hidden: true });
  const cropFrame = h('div', { class: 'crop' });
  cropClip.append(cropFrame);
  const markLayer = h('div', { role: 'group', 'aria-label': words.list });
  const el = h('div', { class: 'marks' }, maskLayer, cropClip, markLayer);
  type MarkNode = { pin: HTMLButtonElement; bubble: HTMLElement; note: HTMLElement; box: HTMLElement | null; content: string; name: string };
  const nodes = new Map<string, MarkNode>();

  function nodeFor(mark: Mark) {
    const existing = nodes.get(mark.key);
    if (existing) return existing;
    const bubble = h('span', { class: 'bubble' });
    const note = h('span', { class: 'pin-note' });
    const pin = h('button', { type: 'button', class: 'pin' }, bubble, note);
    setAttr(pin, 'data-instant', mark.isInstant ?? false);
    const box = mark.shape.kind === 'box' ? h('div', { class: 'box' }) : null;
    const node: MarkNode = { pin, bubble, note, box, content: '', name: '' };
    // Looked up at click time, because `rename` changes the key of a saved draft.
    const withKey = (run: (key: string) => void) => {
      const key = [...nodes].find(([, value]) => value === node)?.[0];
      if (key !== undefined) run(key);
    };
    pin.addEventListener(
      'click',
      (event) => withKey((key) => options.onSelect(key, event.detail === 0)),
      { signal },
    );
    pin.addEventListener(
      'keydown',
      (event) => {
        // The key that saved the comment is still down when the focus arrives here.
        if (event.key === 'Enter' && event.repeat) event.preventDefault();
        if (event.key !== 'Delete' && event.key !== 'Backspace') return;
        event.preventDefault();
        withKey(options.onRemove);
      },
      { signal },
    );
    if (box) markLayer.append(box);
    markLayer.append(pin);
    nodes.set(mark.key, node);
    return node;
  }

  function drop(key: string): void {
    const node = nodes.get(key);
    node?.pin.remove();
    node?.box?.remove();
    nodes.delete(key);
  }

  return {
    el,
    rename(from, to) {
      const node = nodes.get(from);
      if (!node) return;
      nodes.delete(from);
      nodes.set(to, node);
    },
    focus(key) {
      const pin = nodes.get(key)?.pin;
      if (!pin || pin.hidden) return false;
      pin.focus({ preventScroll: true });
      return true;
    },
    press(key) {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      nodes.get(key)?.bubble.animate?.([{ transform: 'scale(0.88)' }, { transform: 'scale(1)' }], {
        duration: 180,
        easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
      });
    },
    update({ marks, masks, masksEditable, selectable, selected, crop, layout, viewport, origin }) {
      for (const key of [...nodes.keys()]) if (!marks.some((mark) => mark.key === key)) drop(key);
      el.hidden = layout === null;
      setAttr(el, 'data-passive', !selectable);
      if (!layout) return;
      const local = (rect: Rect): Rect => ({ ...rect, x: rect.x - origin.x, y: rect.y - origin.y });

      for (const mark of marks) {
        const node = nodeFor(mark);
        const { pin, bubble, note, box } = node;
        const isBox = mark.shape.kind === 'box';
        const rect = anchorRect(mark.shape, layout);
        const tip = { x: rect.x, y: isBox ? rect.y : rect.y + PIN };
        const badge = badgeAt(tip, viewport);
        moveTo(pin, badge.x - origin.x, badge.y - origin.y);
        setAttr(pin, 'data-flip-x', badge.x < tip.x);
        setAttr(pin, 'data-flip-y', badge.y === tip.y);
        const isLeft = badge.x + PIN + HINT_WIDTH > viewport.w && badge.x > viewport.w / 2;
        setAttr(pin, 'data-flip-note', isLeft);
        // Whatever is left beside it in a narrow window.
        const hintRoom = (isLeft ? badge.x : viewport.w - badge.x - PIN) - 16;
        note.style.maxWidth = `${Math.min(HINT_WIDTH, hintRoom)}px`;
        setAttr(pin, 'data-selected', mark.key === selected);
        pin.hidden =
          mark.shape.kind === 'pin' && !pctToClientPoint(mark.shape.pointPct, layout).visible;
        bubble.textContent = mark.seq === null ? '' : String(mark.seq);
        const content = `${mark.images} ${mark.comment}`;
        if (node.content !== content) {
          node.content = content;
          const text = shorten(mark.comment, HINT_LENGTH);
          note.replaceChildren(
            ...(text === '' ? [] : [h('span', { class: 'pin-text', dir: 'auto' }, text)]),
            ...(mark.images > 0
              ? [h('span', { class: 'pin-images' }, icon('image'), words.images(mark.images))]
              : []),
          );
          const what = [
            shorten(mark.comment, NAME_LENGTH),
            ...(mark.images > 0 ? [words.attached(mark.images)] : []),
          ];
          node.name = what.filter((part) => part !== '').join(words.join);
        }
        pin.setAttribute(
          'aria-label',
          mark.seq === null ? words.draft : words.name(mark.seq, node.name),
        );
        if (box) {
          fitTo(box, local(rect));
          setAttr(box, 'data-selected', mark.key === selected);
        }
      }

      maskLayer.replaceChildren(
        ...masks.map((mask, index) => {
          const node = h('div', { class: 'mask' });
          fitTo(node, local(bboxPctToClientRect(mask, layout)));
          if (masksEditable) {
            const remove = iconButton('trash', options.strings.tools.removeArea(index + 1));
            remove.addEventListener('click', () => options.onRemoveMask(index), { once: true });
            node.append(remove);
          }
          return node;
        }),
      );

      const visible = computeVisibleMediaRect(layout);
      cropClip.hidden = crop === null || visible === null;
      if (crop && visible) {
        const clip = local(visible);
        cropClip.style.left = `${clip.x}px`;
        cropClip.style.top = `${clip.y}px`;
        cropClip.style.width = `${clip.w}px`;
        cropClip.style.height = `${clip.h}px`;
        const area = bboxPctToClientRect(crop, layout);
        fitTo(cropFrame, { ...area, x: area.x - visible.x, y: area.y - visible.y });
      }
    },
  };
}
