import type { AnnotationFrame, MediaLayout, Rect } from '@ua/core';
import { computeVisibleMediaRect, OBJECT_FITS } from '@ua/core';

export type Size = { w: number; h: number };

/** Room for the image in the fullscreen layer, clear of the capsule. Null without any room. */
export function mediaStage(viewport: Size): Rect | null {
  const margin = viewport.w < 480 ? 12 : 32;
  const w = viewport.w - margin * 2;
  const h = viewport.h - margin - 96;
  return w > 0 && h > 0 ? { x: margin, y: margin, w, h } : null;
}

export function naturalSize(frame: AnnotationFrame): Size {
  const { surface } = frame;
  return surface.kind === 'media'
    ? { w: surface.naturalW, h: surface.naturalH }
    : { w: surface.geometry.bitmapW, h: surface.geometry.bitmapH };
}

/** Null while there is no room to lay out, e.g. in a hidden container. */
export function fullscreenLayout(frame: AnnotationFrame, viewport: Size): MediaLayout | null {
  const natural = naturalSize(frame);
  if (frame.surface.kind === 'viewport') {
    // Screenshots must line up with the page behind them, so they are never refitted.
    return {
      contentBox: { ...frame.surface.geometry.cssRect },
      naturalW: natural.w,
      naturalH: natural.h,
      objectFit: 'fill',
    };
  }
  const contentBox = mediaStage(viewport);
  return contentBox && { contentBox, naturalW: natural.w, naturalH: natural.h, objectFit: 'contain' };
}

function elementNaturalSize(el: Element): Size | null {
  if (el instanceof HTMLImageElement) return { w: el.naturalWidth, h: el.naturalHeight };
  if (el instanceof HTMLVideoElement) return { w: el.videoWidth, h: el.videoHeight };
  if (el instanceof HTMLCanvasElement) return { w: el.width, h: el.height };
  return null;
}

/** Null while the element has no size. */
export function inlineLayout(target: Element, frame: AnnotationFrame): MediaLayout | null {
  const rect = target.getBoundingClientRect();
  const css = getComputedStyle(target);
  const px = (name: string) => Number.parseFloat(css.getPropertyValue(name)) || 0;
  // Computed lengths ignore transforms while the rect includes them.
  const outerW = target instanceof HTMLElement ? target.offsetWidth : 0;
  const outerH = target instanceof HTMLElement ? target.offsetHeight : 0;
  const sx = outerW > 0 ? rect.width / outerW : 1;
  const sy = outerH > 0 ? rect.height / outerH : 1;
  const left = (px('border-left-width') + px('padding-left')) * sx;
  const right = (px('border-right-width') + px('padding-right')) * sx;
  const top = (px('border-top-width') + px('padding-top')) * sy;
  const bottom = (px('border-bottom-width') + px('padding-bottom')) * sy;
  const w = rect.width - left - right;
  const h = rect.height - top - bottom;
  if (!(w > 0 && h > 0)) return null;

  // The element's own size is density corrected (`srcset`), which `none` and `scale-down` need.
  const own = elementNaturalSize(target);
  const natural = own && own.w > 0 && own.h > 0 ? own : naturalSize(frame);
  const fit = OBJECT_FITS.find((name) => name === css.getPropertyValue('object-fit'));
  const position = css.getPropertyValue('object-position');
  return {
    contentBox: { x: rect.left + left, y: rect.top + top, w, h },
    naturalW: natural.w * sx,
    naturalH: natural.h * sy,
    objectFit: fit ?? 'fill',
    ...(position !== '' && { objectPosition: position }),
  };
}

/** Moves a point onto the visible media, for drags that end outside of it. */
export function clampToMedia(
  point: { x: number; y: number },
  layout: MediaLayout,
): { x: number; y: number } | null {
  const rect = computeVisibleMediaRect(layout);
  if (!rect) return null;
  return {
    x: Math.min(rect.x + rect.w, Math.max(rect.x, point.x)),
    y: Math.min(rect.y + rect.h, Math.max(rect.y, point.y)),
  };
}

export const GAP = 10;
const MARGIN = 12;

/** The part of the page that can be seen, without an on-screen keyboard or what is zoomed away. */
export type Area = Rect & { hasKeyboard: boolean };

export function visibleArea(): Area {
  const view = window.visualViewport;
  if (!view) return { x: 0, y: 0, w: innerWidth, h: innerHeight, hasKeyboard: false };
  return {
    x: view.offsetLeft,
    y: view.offsetTop,
    w: view.width,
    h: view.height,
    // Zooming with two fingers shrinks it as well, but keeps the product.
    hasKeyboard: view.height * view.scale < innerHeight * 0.75,
  };
}

export type NoteSide = 'right' | 'left' | 'below' | 'above' | 'dock';
/** The edge of the note that stays where it is. The other one moves while the content grows. */
export type NoteEdge = 'top' | 'bottom';
export type NotePlace = {
  side: NoteSide;
  edge: NoteEdge;
  x: number;
  /** Where that edge is. */
  y: number;
  w: number;
  /** The most it takes, if what must be shown needs no more. */
  h: number;
  /** All there is. In the dock some of it is left for the mark. */
  room: number;
};

const NOTE_WIDTH = 324;
const NOTE_MIN_WIDTH = 240;
/** Two lines of text, the images and a message. */
const NOTE_ROOM = 164;
/** Padding, images, the line for the length and several messages. */
export const NOTE_EXTRAS = 214;
/** Three lines of text and the images, in the sizes for touch. */
export const DOCK_CONTENT = 196;
/** With a message of two lines. */
const DOCK_HEIGHT = DOCK_CONTENT + 44;
const DOCK_MIN_HEIGHT = 96;
const DOCK_WIDTH = 480;
/** Left above the docked note for the badge of its mark. */
const BADGE_ROOM = 44;

/**
 * Place for the note of `mark`. It does not depend on what the note contains. One edge is next to the
 * mark and stays there: the top one where there is room for the content to come, otherwise the bottom
 * one, and then the lines above move up like in a chat, not the one being typed. Beside the mark the
 * first side with room wins, `side` goes before all others. Without any room, and in narrow windows,
 * it docks at the bottom. `avoid` is the toolbar.
 */
export function placeNote(options: {
  mark: Rect;
  /** Where the note starts when it grows down, and where it ends when it grows up. */
  top: number;
  bottom: number;
  area: Area;
  avoid: Rect | null;
  side?: NoteSide | undefined;
  /** Height of a note with everything in it. Without this much room below, it grows up. */
  full: number;
  /** Kept as long as it is as close to the mark as the other one. */
  edge?: NoteEdge | undefined;
  /** The picture can move out of the way of a docked note. Otherwise the note goes to the top. */
  canShift: boolean;
}): NotePlace {
  const { mark, area, avoid } = options;
  const left = area.x + MARGIN;
  const right = area.x + area.w - MARGIN;

  /** Free stretches of the column, from top to bottom. */
  function spans(x: number, w: number): Array<{ from: number; to: number }> {
    const whole = { from: area.y + MARGIN, to: area.y + area.h - MARGIN };
    if (!avoid || x >= avoid.x + avoid.w + GAP || x + w <= avoid.x - GAP) return [whole];
    return [
      { ...whole, to: Math.min(whole.to, avoid.y - GAP) },
      { ...whole, from: Math.max(whole.from, avoid.y + avoid.h + GAP) },
    ].filter(({ from, to }) => to > from);
  }

  /** With too little room only the line at the bottom edge can rest, because text gives way above it. */
  const rank = ({ edge, h }: { edge: NoteEdge; h: number }) =>
    edge === (options.edge ?? (edge === 'top' && h >= options.full ? 'top' : 'bottom')) ? 0 : 1;

  function beside(side: 'right' | 'left', minWidth: number): NotePlace | null {
    const start = side === 'right' ? mark.x + mark.w + GAP : left;
    const end = side === 'right' ? right : mark.x - GAP;
    const w = Math.min(NOTE_WIDTH, end - start);
    if (w < minWidth || start < left || end > right) return null;
    const x = side === 'right' ? start : end - w;
    const [best] = spans(x, w)
      .filter(({ from, to }) => to - from >= NOTE_ROOM)
      .flatMap(({ from, to }) => {
        const top = Math.max(from, Math.min(options.top, to - NOTE_ROOM));
        const bottom = Math.min(to, Math.max(options.bottom, from + NOTE_ROOM));
        return [
          { edge: 'top' as const, y: top, h: to - top, off: Math.abs(top - options.top) },
          { edge: 'bottom' as const, y: bottom, h: bottom - from, off: Math.abs(bottom - options.bottom) },
        ];
      })
      .sort((a, b) => a.off - b.off || rank(a) - rank(b));
    return best ? { side, edge: best.edge, x, y: best.y, w, h: best.h, room: best.h } : null;
  }

  function over(side: 'below' | 'above', least = NOTE_ROOM): NotePlace | null {
    const w = Math.min(NOTE_WIDTH, right - left);
    const x = Math.max(left, Math.min(mark.x + mark.w / 2 - w / 2, right - w));
    if (w < NOTE_MIN_WIDTH) return null;
    const isBelow = side === 'below';
    const y = isBelow ? mark.y + mark.h + GAP : mark.y - GAP;
    for (const { from, to } of spans(x, w)) {
      const room = isBelow ? to - y : y - from;
      if (from <= y && y <= to && room >= least) {
        return { side, edge: isBelow ? 'top' : 'bottom', x, y, w, h: room, room };
      }
    }
    return null;
  }

  function dock(): NotePlace {
    const w = Math.min(DOCK_WIDTH, right - left);
    const x = area.x + (area.w - w) / 2;
    const free = spans(x, w);
    // The lowest one, unless the toolbar was moved and leaves too little there.
    const span =
      free.findLast(({ from, to }) => to - from >= DOCK_HEIGHT + mark.h) ??
      free.reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a), {
        from: area.y,
        to: area.y + DOCK_MIN_HEIGHT,
      });
    // What is left above shows the mark.
    const h = Math.max(DOCK_MIN_HEIGHT, Math.min(DOCK_HEIGHT, span.to - span.from - BADGE_ROOM));
    const room = span.to - span.from;
    const first = free[0];
    const isOver = mark.y + mark.h + GAP > span.to - h && mark.y < span.to;
    if (!options.canShift && isOver && first && first.from + h + GAP <= mark.y) {
      return { side: 'dock', edge: 'top', x, y: first.from, w, h, room: h };
    }
    return { side: 'dock', edge: 'bottom', x, y: span.to, w, h, room };
  }

  if (isNarrow(area)) return dock();
  const { side } = options;
  const tries: Record<Exclude<NoteSide, 'dock'>, () => NotePlace | null> = {
    right: () => beside('right', NOTE_WIDTH),
    left: () => beside('left', NOTE_WIDTH),
    below: () => over('below'),
    above: () => over('above'),
  };
  const kept =
    side === undefined || side === 'dock'
      ? null
      : (tries[side]() ?? (side === 'right' || side === 'left' ? beside(side, NOTE_MIN_WIDTH) : null));
  return (
    kept ??
    tries.right() ??
    tries.left() ??
    over('below', options.full) ??
    tries.above() ??
    tries.below() ??
    beside('right', NOTE_MIN_WIDTH) ??
    beside('left', NOTE_MIN_WIDTH) ??
    dock()
  );
}

export const isNarrow = (area: Area): boolean => area.w <= 480 || area.hasKeyboard;

/**
 * How far the picture has to move up so that a docked note does not hide the mark. It counts with the
 * highest note, so that the picture rests from the start while the note grows. Of a mark that is too
 * large for the room above, the upper end with the badge stays in sight.
 */
export function shiftAbove(place: NotePlace, mark: Rect, area: Area): number {
  if (place.edge === 'top') return 0;
  const over = mark.y + mark.h - (place.y - place.h - GAP);
  return over > 0 ? -Math.min(over, Math.max(0, mark.y - area.y - MARGIN)) : 0;
}

/** Top left corner for a card next to `anchor`: right, left, below, above, then clamped. */
export function placeCard(anchor: Rect, card: Size, viewport: Size): { x: number; y: number } {
  const clamp = (value: number, size: number, total: number) =>
    Math.max(MARGIN, Math.min(value, total - size - MARGIN));
  const alignedY = clamp(anchor.y, card.h, viewport.h);
  const right = anchor.x + anchor.w + GAP;
  if (right + card.w + MARGIN <= viewport.w) return { x: right, y: alignedY };
  const left = anchor.x - GAP - card.w;
  if (left >= MARGIN) return { x: left, y: alignedY };
  const x = clamp(anchor.x + anchor.w / 2 - card.w / 2, card.w, viewport.w);
  const below = anchor.y + anchor.h + GAP;
  if (below + card.h + MARGIN <= viewport.h) return { x, y: below };
  return { x, y: clamp(anchor.y - GAP - card.h, card.h, viewport.h) };
}
