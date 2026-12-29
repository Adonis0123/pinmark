import type { ArrowShape, MediaLayout } from '@ua/core';
import { arrowQuadraticPoints, MIN_BOX_PCT } from '@ua/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHistory } from './history.js';
import type { Mark, MarksState } from './marks.js';
import { arrowPathD, createMarksLayer } from './marks.js';
import { stringsFor } from './strings.js';

const LAYOUT: MediaLayout = {
  contentBox: { x: 100, y: 50, w: 800, h: 400 },
  naturalW: 800,
  naturalH: 400,
  objectFit: 'fill',
};
const VIEWPORT = { w: 1200, h: 800 };
const ORIGIN = { x: 0, y: 0 };

const toClient = (xPct: number, yPct: number) => ({
  clientX: LAYOUT.contentBox.x + (LAYOUT.contentBox.w * xPct) / 100,
  clientY: LAYOUT.contentBox.y + (LAYOUT.contentBox.h * yPct) / 100,
});

function ptr(type: string, xPct: number, yPct: number, init: PointerEventInit = {}): PointerEvent {
  return new PointerEvent(type, {
    ...toClient(xPct, yPct),
    button: 0,
    isPrimary: true,
    pointerId: 1,
    bubbles: true,
    composed: true,
    cancelable: true,
    ...init,
  });
}

function makeState(marks: Mark[], extra: Partial<MarksState> = {}): MarksState {
  return {
    marks,
    masks: [],
    masksEditable: false,
    selectable: true,
    selected: null,
    crop: null,
    layout: LAYOUT,
    viewport: VIEWPORT,
    origin: ORIGIN,
    ...extra,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('SVG arrow rendering', () => {
  it('renders quadratic curve, auto-shortened arrowhead, white halo, accent stroke and badge', () => {
    const life = new AbortController();
    const layer = createMarksLayer({
      signal: life.signal,
      strings: stringsFor('en'),
      onSelect: vi.fn(),
      onRemove: vi.fn(),
      onRemoveMask: vi.fn(),
    });
    document.body.append(layer.el);

    const arrow: ArrowShape = {
      kind: 'arrow',
      fromPct: { x: 10, y: 20 },
      toPct: { x: 60, y: 70 },
      bend: 20,
    };
    layer.update(
      makeState([{ key: 'a1', shape: arrow, seq: 1, comment: 'Move right', images: 0 }], {
        selected: 'a1',
      }),
    );

    const svg = layer.el.querySelector('svg.arrow-layer');
    expect(svg).not.toBeNull();
    const expectedCurve = arrowQuadraticPoints(
      { x: 180, y: 130 },
      { x: 580, y: 330 },
      20,
      { headLength: 14 },
    );
    const expectedD = arrowPathD(expectedCurve);
    expect(layer.el.querySelector('.arrow-halo')?.getAttribute('d')).toBe(expectedD);
    expect(layer.el.querySelector('.arrow-stroke')?.getAttribute('d')).toBe(expectedD);
    expect(layer.el.querySelector('.arrow-hit')?.getAttribute('d')).toBe(expectedD);
    expect(layer.el.querySelector('.pin .bubble')?.textContent).toBe('1');
    expect(layer.el.querySelector('.arrow-group')?.hasAttribute('data-selected')).toBe(true);

    // Short arrow auto-shortens arrowhead (chord = 10px -> headLength = 4.5px).
    const shortCurve = arrowQuadraticPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, 0, { headLength: 14 });
    expect(shortCurve.headLength).toBeCloseTo(4.5, 5);
    expect(arrowPathD(shortCurve)).toContain('M 0 0 Q 5 0 10 0 M ');

    // Preview arrow renders when drawing.
    layer.update(
      makeState([], {
        previewArrow: { fromPct: { x: 20, y: 20 }, toPct: { x: 40, y: 50 } },
      }),
    );
    const preview = layer.el.querySelector<SVGGElement>('.arrow-preview')!;
    expect(preview.style.display).not.toBe('none');
    expect(preview.querySelector('.arrow-stroke')?.getAttribute('d')).toContain('M 260 130 Q');

    life.abort();
  });
});

describe('direct manipulation', () => {
  it('drags a pin to a new clamped pointPct and rolls back on pointercancel', () => {
    const life = new AbortController();
    const onSelect = vi.fn();
    const onShapePreview = vi.fn();
    const onShapeCommit = vi.fn();
    const layer = createMarksLayer({
      signal: life.signal,
      strings: stringsFor('en'),
      onSelect,
      onRemove: vi.fn(),
      onRemoveMask: vi.fn(),
      onShapePreview,
      onShapeCommit,
    });
    document.body.append(layer.el);

    const mark: Mark = {
      key: 'p1',
      shape: { kind: 'pin', pointPct: { x: 20, y: 30 } },
      seq: 1,
      comment: 'pin',
      images: 0,
    };
    layer.update(makeState([mark]));

    const pin = layer.el.querySelector<HTMLButtonElement>('.pin')!;
    pin.dispatchEvent(ptr('pointerdown', 20, 30));
    pin.dispatchEvent(ptr('pointermove', 50, 60));
    expect(onShapePreview).toHaveBeenLastCalledWith('p1', {
      kind: 'pin',
      pointPct: { x: expect.closeTo(50, 5), y: expect.closeTo(60, 5) },
    });
    pin.dispatchEvent(ptr('pointerup', 50, 60));
    expect(onShapeCommit).toHaveBeenCalledTimes(1);
    expect(onShapeCommit).toHaveBeenCalledWith(
      'p1',
      { kind: 'pin', pointPct: { x: expect.closeTo(50, 5), y: expect.closeTo(60, 5) } },
      mark.shape,
    );
    // Trailing synthetic mouse click (detail: 1) is suppressed after drag.
    pin.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
    expect(onSelect).not.toHaveBeenCalled();

    // Cancelled drag rolls back to original shape without committing.
    onShapeCommit.mockClear();
    pin.dispatchEvent(ptr('pointerdown', 20, 30));
    pin.dispatchEvent(ptr('pointermove', 70, 70));
    pin.dispatchEvent(ptr('pointercancel', 70, 70));
    expect(onShapeCommit).not.toHaveBeenCalled();
    expect(onShapePreview).toHaveBeenLastCalledWith('p1', mark.shape);

    life.abort();
  });

  it('drags a box body and resizes all 4 corners respecting MIN_BOX_PCT', () => {
    const life = new AbortController();
    const onShapePreview = vi.fn();
    const onShapeCommit = vi.fn();
    const layer = createMarksLayer({
      signal: life.signal,
      strings: stringsFor('en'),
      onSelect: vi.fn(),
      onRemove: vi.fn(),
      onRemoveMask: vi.fn(),
      onShapePreview,
      onShapeCommit,
    });
    document.body.append(layer.el);

    const mark: Mark = {
      key: 'b1',
      shape: { kind: 'box', bboxPct: { x: 20, y: 20, w: 30, h: 30 } },
      seq: 1,
      comment: 'box',
      images: 0,
    };
    layer.update(makeState([mark], { selected: 'b1' }));

    // Drag box body by (+10%, +15%).
    const box = layer.el.querySelector<HTMLElement>('.box')!;
    box.dispatchEvent(ptr('pointerdown', 30, 30));
    box.dispatchEvent(ptr('pointermove', 40, 45));
    box.dispatchEvent(ptr('pointerup', 40, 45));
    expect(onShapeCommit).toHaveBeenCalledWith(
      'b1',
      {
        kind: 'box',
        bboxPct: {
          x: expect.closeTo(30, 5),
          y: expect.closeTo(35, 5),
          w: expect.closeTo(30, 5),
          h: expect.closeTo(30, 5),
        },
      },
      mark.shape,
    );

    // Resize SE corner past NW corner clamps to MIN_BOX_PCT.
    onShapeCommit.mockClear();
    const handles = layer.el.querySelectorAll<HTMLButtonElement>('.resize-handle');
    expect(handles).toHaveLength(4);
    for (const handle of handles) expect(handle.hidden).toBe(false);

    const se = layer.el.querySelector<HTMLButtonElement>('.resize-handle[data-corner="se"]')!;
    se.dispatchEvent(ptr('pointerdown', 50, 50));
    se.dispatchEvent(ptr('pointermove', 10, 10));
    se.dispatchEvent(ptr('pointerup', 10, 10));
    expect(onShapeCommit).toHaveBeenCalledWith(
      'b1',
      {
        kind: 'box',
        bboxPct: {
          x: expect.closeTo(20, 5),
          y: expect.closeTo(20, 5),
          w: expect.closeTo(MIN_BOX_PCT, 5),
          h: expect.closeTo(MIN_BOX_PCT, 5),
        },
      },
      mark.shape,
    );

    // Resize NW corner outward.
    onShapeCommit.mockClear();
    const nw = layer.el.querySelector<HTMLButtonElement>('.resize-handle[data-corner="nw"]')!;
    nw.dispatchEvent(ptr('pointerdown', 20, 20));
    nw.dispatchEvent(ptr('pointermove', 10, 10));
    nw.dispatchEvent(ptr('pointerup', 10, 10));
    expect(onShapeCommit).toHaveBeenCalledWith(
      'b1',
      {
        kind: 'box',
        bboxPct: {
          x: expect.closeTo(10, 5),
          y: expect.closeTo(10, 5),
          w: expect.closeTo(40, 5),
          h: expect.closeTo(40, 5),
        },
      },
      mark.shape,
    );

    life.abort();
  });

  it('drags arrow body, endpoints, midpoint bend handle (with dblclick straighten), and flips arrow', () => {
    const life = new AbortController();
    const onShapeCommit = vi.fn();
    const layer = createMarksLayer({
      signal: life.signal,
      strings: stringsFor('en'),
      onSelect: vi.fn(),
      onRemove: vi.fn(),
      onRemoveMask: vi.fn(),
      onShapePreview: vi.fn(),
      onShapeCommit,
    });
    document.body.append(layer.el);

    const arrow: ArrowShape = {
      kind: 'arrow',
      fromPct: { x: 20, y: 50 },
      toPct: { x: 60, y: 50 },
    };
    layer.update(
      makeState([{ key: 'a1', shape: arrow, seq: 1, comment: 'arrow', images: 0 }], {
        selected: 'a1',
      }),
    );

    // Drag whole arrow body by (+10%, +10%).
    const hit = layer.el.querySelector<SVGPathElement>('.arrow-hit')!;
    hit.dispatchEvent(ptr('pointerdown', 40, 50));
    hit.dispatchEvent(ptr('pointermove', 50, 60));
    hit.dispatchEvent(ptr('pointerup', 50, 60));
    expect(onShapeCommit).toHaveBeenLastCalledWith(
      'a1',
      {
        kind: 'arrow',
        fromPct: { x: expect.closeTo(30, 5), y: expect.closeTo(60, 5) },
        toPct: { x: expect.closeTo(70, 5), y: expect.closeTo(60, 5) },
      },
      arrow,
    );

    // Drag `to` endpoint handle.
    onShapeCommit.mockClear();
    const toHandle = layer.el.querySelector<HTMLButtonElement>('.arrow-handle[data-handle="to"]')!;
    toHandle.dispatchEvent(ptr('pointerdown', 60, 50));
    toHandle.dispatchEvent(ptr('pointermove', 80, 25));
    toHandle.dispatchEvent(ptr('pointerup', 80, 25));
    expect(onShapeCommit).toHaveBeenLastCalledWith(
      'a1',
      {
        kind: 'arrow',
        fromPct: { x: 20, y: 50 },
        toPct: { x: expect.closeTo(80, 5), y: expect.closeTo(25, 5) },
      },
      arrow,
    );

    // Drag midpoint `bend` handle perpendicular to horizontal chord (from x=20..60 -> chord = 320px).
    // Moving 80px down (+20% y -> +80px) gives sagitta = +80px -> bend = +25%.
    onShapeCommit.mockClear();
    const bendHandle = layer.el.querySelector<HTMLButtonElement>('.arrow-handle[data-handle="bend"]')!;
    bendHandle.dispatchEvent(ptr('pointerdown', 40, 50));
    bendHandle.dispatchEvent(ptr('pointermove', 40, 70));
    bendHandle.dispatchEvent(ptr('pointerup', 40, 70));
    expect(onShapeCommit).toHaveBeenLastCalledWith(
      'a1',
      {
        kind: 'arrow',
        fromPct: { x: 20, y: 50 },
        toPct: { x: 60, y: 50 },
        bend: 25,
      },
      arrow,
    );

    // Update mark with bent arrow, then double-click bend handle to straighten.
    const bent: ArrowShape = { ...arrow, bend: 25 };
    layer.update(
      makeState([{ key: 'a1', shape: bent, seq: 1, comment: 'arrow', images: 0 }], {
        selected: 'a1',
      }),
    );
    onShapeCommit.mockClear();
    bendHandle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(onShapeCommit).toHaveBeenCalledWith(
      'a1',
      { kind: 'arrow', fromPct: { x: 20, y: 50 }, toPct: { x: 60, y: 50 } },
      bent,
    );

    // Flip button swaps fromPct/toPct and negates bend.
    onShapeCommit.mockClear();
    const flip = layer.el.querySelector<HTMLButtonElement>('.arrow-flip')!;
    flip.click();
    expect(onShapeCommit).toHaveBeenCalledWith(
      'a1',
      { kind: 'arrow', fromPct: { x: 60, y: 50 }, toPct: { x: 20, y: 50 }, bend: -25 },
      bent,
    );

    life.abort();
  });

  it('emits 0.5% and Shift 5% keyboard nudges on a focused mark', () => {
    const life = new AbortController();
    const onNudge = vi.fn();
    const layer = createMarksLayer({
      signal: life.signal,
      strings: stringsFor('en'),
      onSelect: vi.fn(),
      onRemove: vi.fn(),
      onRemoveMask: vi.fn(),
      onNudge,
    });
    document.body.append(layer.el);
    layer.update(
      makeState([
        { key: 'p1', shape: { kind: 'pin', pointPct: { x: 50, y: 50 } }, seq: 1, comment: 'a', images: 0 },
      ]),
    );

    const pin = layer.el.querySelector<HTMLButtonElement>('.pin')!;
    pin.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }));
    pin.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, cancelable: true }));
    expect(onNudge.mock.calls).toEqual([
      ['p1', 0.5, 0],
      ['p1', 0, -5],
    ]);

    life.abort();
  });
});

describe('createHistory coalescing & replaceTop', () => {
  it('coalesces rapid pushes for the same key within 600ms into a single undo step', () => {
    const history = createHistory<string>();
    expect(history.pushCoalesced('nudge:1', 's0', 600, 1000)).toBe(true);
    expect(history.pushCoalesced('nudge:1', 's1', 600, 1200)).toBe(false);
    expect(history.pushCoalesced('nudge:1', 's2', 600, 1500)).toBe(false);

    // One undo returns directly to the pre-burst snapshot `s0`.
    expect(history.undo('s3')).toBe('s0');
    expect(history.undo('s0')).toBeUndefined();
    expect(history.redo('s0')).toBe('s3');

    // Beyond 600ms or switching keys records a fresh undo entry.
    expect(history.pushCoalesced('nudge:1', 's3', 600, 2000)).toBe(true);
    expect(history.pushCoalesced('nudge:1', 's4', 600, 2700)).toBe(true);
    expect(history.pushCoalesced('nudge:2', 's5', 600, 2800)).toBe(true);
    expect(history.undo('s6')).toBe('s5');
    expect(history.undo('s5')).toBe('s4');
    expect(history.undo('s4')).toBe('s3');
  });

  it('replaces the top undo snapshot with replaceTop and clears redo stack', () => {
    const history = createHistory<string>();
    history.push('s0');
    history.push('s1');
    expect(history.undo('s2')).toBe('s1');
    history.replaceTop('s0-replaced');
    expect(history.redo('s1')).toBeUndefined();
    expect(history.undo('s1')).toBe('s0-replaced');
  });
});
