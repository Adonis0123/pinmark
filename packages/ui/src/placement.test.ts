import type { MediaLayout, Rect } from '@ua/core';
import { arrowQuadraticPoints, pctToClientPoint } from '@ua/core';
import { describe, expect, it } from 'vitest';
import type { Area, NotePlace } from './layout.js';
import { GAP, NOTE_EXTRAS, placeNote, shiftAbove } from './layout.js';
import {
  ARROW_HANDLE_PAD_PX,
  anchorRect,
  arrowFlipCenter,
  BOX_HANDLE_PAD_PX,
  FLIP_RADIUS_PX,
  markBounds,
} from './marks.js';

const area = (w: number, h: number, more: Partial<Area> = {}): Area => ({ x: 0, y: 0, w, h, hasKeyboard: false, ...more });
const toolbar = ({ w, h }: Area): Rect => ({ x: (w - 340) / 2, y: h - 56, w: 340, h: 44 });
const touches = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const isInside = (a: Rect, b: Rect) =>
  a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
const pinAt = (view: Area, x: number, y: number): Rect => ({
  x: view.x + 12 + (view.w - 52) * x,
  y: view.y + 12 + (view.h - 130) * y,
  w: 28,
  h: 28,
});
const grid = [0, 0.5, 1].flatMap((x) => [0, 0.5, 1].map((y) => [x, y] as const));
/** The note with this height. */
const note = ({ x, y, w, h, edge }: NotePlace, height = h): Rect => ({
  x,
  y: edge === 'top' ? y : y - height,
  w,
  h: height,
});
const place = (view: Area, mark: Rect, more: Partial<Parameters<typeof placeNote>[0]> = {}) =>
  placeNote({
    mark,
    top: mark.y - 8,
    bottom: mark.y + mark.h + 8,
    area: view,
    avoid: toolbar(view),
    full: Math.min(172, view.h * 0.4) + NOTE_EXTRAS,
    canShift: false,
    ...more,
  });
const LINE = 44;

describe('place of a note', () => {
  it.each([area(1280, 720), area(800, 500), area(640, 360)])('covers neither mark nor toolbar in $w x $h', (view) => {
    for (const [x, y] of grid) {
      const mark = pinAt(view, x, y);
      const at = place(view, mark);
      expect(at.side).not.toBe('dock');
      // Room for text, images and a message.
      expect(at.h).toBeGreaterThanOrEqual(164);
      for (const height of [LINE, at.h]) {
        const rect = note(at, height);
        expect(touches(rect, mark)).toBe(false);
        expect(touches(rect, toolbar(view))).toBe(false);
        expect(isInside(rect, view)).toBe(true);
        // Next to its mark however short it is.
        const gapY = Math.max(rect.y - mark.y - mark.h, mark.y - rect.y - height);
        expect(gapY).toBeLessThanOrEqual(at.side === 'above' || at.side === 'below' ? GAP : -20);
      }
    }
  });

  it('puts one line level with the pin, and grows to where there is room', () => {
    const view = area(1280, 720);
    for (const [y, edge] of [[0, 'top'], [0.3, 'top'], [0.5, 'bottom'], [1, 'bottom']] as const) {
      const mark = pinAt(view, 0.3, y);
      const at = place(view, mark);
      expect(at.edge).toBe(edge);
      expect(note(at, LINE).y).toBe(Math.max(12, mark.y - 8));
    }
  });

  it('keeps the edge while it fits, although the other one would too', () => {
    const view = area(1280, 720);
    const mark = pinAt(view, 0.3, 0.3);
    expect(place(view, mark).edge).toBe('top');
    expect(place(view, mark, { edge: 'bottom' }).edge).toBe('bottom');
    expect(place(view, pinAt(view, 0.3, 0), { edge: 'bottom' }).edge).toBe('top');
  });

  it('grows down only where a full note fits', () => {
    const view = area(1280, 720);
    // The toolbar leaves 642 px, and a full note takes 386.
    const edgeAt = (y: number) => place(view, { x: 400, y, w: 28, h: 28 }).edge;
    expect(edgeAt(264)).toBe('top');
    expect(edgeAt(278)).toBe('bottom');
  });

  it('ends right above a mark that leaves no room beside it', () => {
    const view = area(1280, 720);
    const mark = { x: 100, y: 400, w: 1080, h: 150 };
    expect(place(view, mark)).toMatchObject({ side: 'above', edge: 'bottom', y: 400 - GAP });
  });

  it('gets narrower before it covers a large area', () => {
    const view = area(1280, 720);
    const mark = { x: 196, y: 40, w: 800, h: 560 };
    expect(place(view, mark, { top: 68 })).toMatchObject({
      side: 'right',
      w: view.w - 12 - (mark.x + mark.w + GAP),
    });
  });

  it('keeps its side while there is room, although another one would win now', () => {
    const view = area(1280, 720);
    const mark = pinAt(view, 0.5, 0.5);
    expect(place(view, mark, { avoid: null }).side).toBe('right');
    expect(place(view, mark, { avoid: null, side: 'left' }).side).toBe('left');
    expect(place(view, pinAt(view, 0, 0.5), { side: 'left' }).side).toBe('right');
  });

  it('docks above the toolbar in narrow windows and above the keyboard, with the mark in view', () => {
    const views = [
      { view: area(375, 667), h: 240 },
      { view: area(375, 320), h: 194 },
      { view: area(375, 360, { y: 20, hasKeyboard: true }), h: 240 },
    ];
    for (const { view, h } of views) {
      // The keyboard covers the toolbar.
      const avoid = view.hasKeyboard ? { x: 12, y: 611, w: 351, h: 44 } : toolbar(view);
      for (const [x, y] of grid) {
        const mark = pinAt(view, x, y);
        const at = place(view, mark, { avoid, canShift: true });
        expect(at).toMatchObject({ side: 'dock', edge: 'bottom', w: 351, h });
        // One place of the picture for every height of the note.
        const moved = { ...mark, y: mark.y + shiftAbove(at, mark, view) };
        expect(isInside(moved, view)).toBe(true);
        for (const height of [56, 104, at.h]) {
          const rect = note(at, height);
          expect(isInside(rect, view)).toBe(true);
          expect(touches(rect, avoid)).toBe(false);
          expect(touches(rect, moved)).toBe(false);
        }
        expect(isInside(note(at, at.room), view)).toBe(true);
      }
    }
  });

  it('docks at the top when the picture belongs to the page and the mark is at the bottom', () => {
    const view = area(375, 667);
    const mark = { x: 100, y: 500, w: 28, h: 28 };
    const at = place(view, mark);
    expect(at).toMatchObject({ side: 'dock', edge: 'top', y: 12 });
  });

  it('leaves a large mark in sight above a short note, and its badge above the highest one', () => {
    const view = area(375, 320);
    const mark = { x: 92, y: 20, w: 175, h: 155 };
    const at = place(view, mark, { canShift: true });
    const top = mark.y + shiftAbove(at, mark, view);
    expect(top).toBe(12);
    expect(note(at, 56).y).toBeGreaterThanOrEqual(top + mark.h);
    expect(note(at, at.h).y).toBeGreaterThanOrEqual(top + 28);
  });

  it('places notes clear of straight and curved arrow bounds and their start badge', () => {
    const view = area(1280, 720);
    const layout: MediaLayout = {
      contentBox: { x: 100, y: 40, w: 1000, h: 600 },
      naturalW: 1000,
      naturalH: 600,
      objectFit: 'fill',
    };
    const arrow = {
      kind: 'arrow' as const,
      fromPct: { x: 20, y: 50 },
      toPct: { x: 50, y: 50 },
      bend: 30,
    };
    const curveRect = anchorRect(arrow, layout);
    // Curve bends downward (+30% of 300px chord = 90px sagitta).
    expect(curveRect.h).toBeGreaterThan(80);
    const { all, badge } = markBounds(arrow, layout, view);
    expect(all.y).toBeLessThanOrEqual(badge.y);
    expect(all.y + all.h).toBeGreaterThanOrEqual(curveRect.y + curveRect.h);

    const at = place(view, all, { top: badge.y + badge.h, bottom: all.y + all.h });
    const rect = note(at, at.h);
    expect(touches(rect, all)).toBe(false);
    expect(touches(rect, toolbar(view))).toBe(false);
    expect(isInside(rect, view)).toBe(true);
  });

  it('maintains >= 12px clearance from inflated box resize handles', () => {
    const view = area(1280, 720);
    const layout: MediaLayout = {
      contentBox: { x: 100, y: 40, w: 1000, h: 600 },
      naturalW: 1000,
      naturalH: 600,
      objectFit: 'fill',
    };
    const box = { kind: 'box' as const, bboxPct: { x: 10, y: 20, w: 20, h: 30 } };
    const rawBox = anchorRect(box, layout);
    const handleBox: Rect = {
      x: rawBox.x - BOX_HANDLE_PAD_PX,
      y: rawBox.y - BOX_HANDLE_PAD_PX,
      w: rawBox.w + BOX_HANDLE_PAD_PX * 2,
      h: rawBox.h + BOX_HANDLE_PAD_PX * 2,
    };
    const { all, badge } = markBounds(box, layout, view);
    expect(all.x).toBeLessThanOrEqual(handleBox.x);
    expect(all.x + all.w).toBeGreaterThanOrEqual(handleBox.x + handleBox.w);
    expect(all.y + all.h).toBeGreaterThanOrEqual(handleBox.y + handleBox.h);

    const at = place(view, all, { top: badge.y + badge.h, bottom: all.y + all.h });
    const rect = note(at, at.h);
    expect(touches(rect, handleBox)).toBe(false);
    const clearance = Math.max(
      rect.x - (handleBox.x + handleBox.w),
      handleBox.x - (rect.x + rect.w),
      rect.y - (handleBox.y + handleBox.h),
      handleBox.y - (rect.y + rect.h),
    );
    expect(clearance).toBeGreaterThanOrEqual(12);
  });

  it('maintains >= 12px clearance from arrow handles and .arrow-flip button', () => {
    const view = area(1280, 720);
    const layout: MediaLayout = {
      contentBox: { x: 100, y: 40, w: 1000, h: 600 },
      naturalW: 1000,
      naturalH: 600,
      objectFit: 'fill',
    };
    const arrow = {
      kind: 'arrow' as const,
      fromPct: { x: 25, y: 45 },
      toPct: { x: 45, y: 45 },
      bend: 0,
    };
    const from = pctToClientPoint(arrow.fromPct, layout);
    const to = pctToClientPoint(arrow.toPct, layout);
    const curve = arrowQuadraticPoints(from, to, 0, { headLength: 14 });
    const flip = arrowFlipCenter(curve, view);
    const flipRect: Rect = {
      x: flip.x - FLIP_RADIUS_PX,
      y: flip.y - FLIP_RADIUS_PX,
      w: FLIP_RADIUS_PX * 2,
      h: FLIP_RADIUS_PX * 2,
    };
    const rawCurve = anchorRect(arrow, layout);
    const handleCurve: Rect = {
      x: rawCurve.x - ARROW_HANDLE_PAD_PX,
      y: rawCurve.y - ARROW_HANDLE_PAD_PX,
      w: rawCurve.w + ARROW_HANDLE_PAD_PX * 2,
      h: rawCurve.h + ARROW_HANDLE_PAD_PX * 2,
    };

    const { all, badge } = markBounds(arrow, layout, view);
    // Inflated markBounds must enclose both arrow handles and .arrow-flip.
    expect(isInside(handleCurve, all)).toBe(true);
    expect(isInside(flipRect, all)).toBe(true);

    const at = place(view, all, { top: badge.y + badge.h, bottom: all.y + all.h });
    const rect = note(at, at.h);
    const clearanceFrom = (obstacle: Rect) =>
      Math.max(
        rect.x - (obstacle.x + obstacle.w),
        obstacle.x - (rect.x + rect.w),
        rect.y - (obstacle.y + obstacle.h),
        obstacle.y - (rect.y + rect.h),
      );
    expect(clearanceFrom(handleCurve)).toBeGreaterThanOrEqual(12);
    expect(clearanceFrom(flipRect)).toBeGreaterThanOrEqual(12);
  });
});
