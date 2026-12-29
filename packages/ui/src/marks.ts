import type {
  AnnotationSession,
  ArrowCurve,
  ArrowShape,
  BBoxPct,
  BoxCorner,
  MediaLayout,
  Point,
  PointPct,
  Rect,
} from '@ua/core';
import {
  arrowQuadraticPoints,
  bboxPctToClientRect,
  clientPointToPct,
  computeVisibleMediaRect,
  flipArrow,
  MAX_ARROW_BEND,
  MIN_BOX_PCT,
  nudgeShape,
  pctToClientPoint,
  resizeBox,
} from '@ua/core';
import { h, icon, iconButton, setAttr } from './dom.js';
import type { Size } from './layout.js';
import { clampToMedia } from './layout.js';
import type { Strings } from './strings.js';

const PIN = 28;
const DRAG_THRESHOLD_PX = 4;
const ARROW_HEAD_LENGTH_PX = 14;
const ARROW_STROKE_WIDTH_PX = 3;
const ARROW_HALO_WIDTH_PX = 6.5;
/** Outer protrusion of box corner resize handles + focus/shadow halo. */
export const BOX_HANDLE_PAD_PX = 8;
/** Outer protrusion of arrow endpoint & bend handles. */
export const ARROW_HANDLE_PAD_PX = 6;
export const FLIP_OFFSET_PX = 24;
export const FLIP_RADIUS_PX = 12;
const SVG_NS = 'http://www.w3.org/2000/svg';
const CORNERS: readonly BoxCorner[] = ['nw', 'ne', 'sw', 'se'];

/** Key of the pin, box or arrow that has no comment yet. */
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
  /** Allows dragging boxes by their body (disabled in arrow tool so arrows can start inside boxes). */
  draggableBoxes?: boolean;
  /** True while an inline note editor is open so box resize handles dim out of the way. */
  editing?: boolean;
  selected: string | null;
  crop: BBoxPct | null;
  /** Live arrow currently being drawn on the canvas. */
  previewArrow?: { fromPct: PointPct; toPct: PointPct; bend?: number } | null;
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

export type MarksLayerOptions = {
  signal: AbortSignal;
  strings: Strings;
  onSelect(key: string, isKeyboard: boolean): void;
  /** Delete or Backspace on a focused pin. */
  onRemove(key: string): void;
  onRemoveMask(index: number): void;
  /** Live preview during drag, resize or bend (before commit). */
  onShapePreview?(key: string, shape: MarkShape): void;
  /** Finalized shape change after drag, resize, bend double-click or arrow flip. */
  onShapeCommit?(key: string, shape: MarkShape, before: MarkShape): void;
  /** Keyboard arrow-key nudge on a focused mark (`0.5%` or `5%` with Shift). */
  onNudge?(key: string, dxPct: number, dyPct: number): void;
  /** Optional magnetic snap resolver for pin/arrow drags (bypassed when Alt is held). */
  resolveSnapPoint?(point: Point, altKey: boolean, mode: 'center' | 'edge'): Point | null;
};

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | undefined> = {},
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== undefined) el.setAttribute(name, String(value));
  }
  return el;
}

function moveTo(el: HTMLElement, x: number, y: number): void {
  el.style.transform = `translate(${x}px, ${y}px)`;
}

function fitTo(el: HTMLElement, rect: Rect): void {
  moveTo(el, rect.x, rect.y);
  el.style.width = `${rect.w}px`;
  el.style.height = `${rect.h}px`;
}

/** SVG path data for an `ArrowCurve`, matching `@ua/browser`'s Canvas 2D compositor 1:1. */
export function arrowPathD(curve: ArrowCurve): string {
  let d = `M ${curve.start.x} ${curve.start.y} Q ${curve.control.x} ${curve.control.y} ${curve.end.x} ${curve.end.y}`;
  if (curve.headLength > 0) {
    const leftAngle = curve.endAngleRad + Math.PI - curve.headSpreadRad;
    const rightAngle = curve.endAngleRad + Math.PI + curve.headSpreadRad;
    const lx = curve.end.x + Math.cos(leftAngle) * curve.headLength;
    const ly = curve.end.y + Math.sin(leftAngle) * curve.headLength;
    const rx = curve.end.x + Math.cos(rightAngle) * curve.headLength;
    const ry = curve.end.y + Math.sin(rightAngle) * curve.headLength;
    d += ` M ${lx} ${ly} L ${curve.end.x} ${curve.end.y} L ${rx} ${ry}`;
  }
  return d;
}

function quadExtrema1D(p0: number, p1: number, p2: number): [number, number] {
  const values = [p0, p2, 0.25 * p0 + 0.5 * p1 + 0.25 * p2];
  const denom = p0 - 2 * p1 + p2;
  if (denom !== 0) {
    const t = (p0 - p1) / denom;
    if (t > 0 && t < 1) {
      const mt = 1 - t;
      values.push(mt * mt * p0 + 2 * mt * t * p1 + t * t * p2);
    }
  }
  return [Math.min(...values), Math.max(...values)];
}

/** Tight client-pixel bounding box of the rendered quadratic Bézier arrow curve. */
function arrowClientRect(shape: ArrowShape, layout: MediaLayout): Rect {
  const start = pctToClientPoint(shape.fromPct, layout);
  const end = pctToClientPoint(shape.toPct, layout);
  const curve = arrowQuadraticPoints(start, end, shape.bend ?? 0, {
    headLength: ARROW_HEAD_LENGTH_PX,
  });
  const [minX, maxX] = quadExtrema1D(curve.start.x, curve.control.x, curve.end.x);
  const [minY, maxY] = quadExtrema1D(curve.start.y, curve.control.y, curve.end.y);
  return { x: minX, y: minY, w: Math.max(0, maxX - minX), h: Math.max(0, maxY - minY) };
}

/** Point the bubble tail touches: the pin itself, the box rect, or the arrow bounding rect. */
export function anchorRect(shape: MarkShape, layout: MediaLayout): Rect {
  if (shape.kind === 'box') return bboxPctToClientRect(shape.bboxPct, layout);
  if (shape.kind === 'arrow') return arrowClientRect(shape, layout);
  const { x, y } = pctToClientPoint(shape.pointPct, layout);
  return { x, y: y - PIN, w: PIN, h: PIN };
}

/** The numbered badge. At the right and the top edge it flips inward. */
function badgeAt(tip: { x: number; y: number }, viewport: Size): Rect {
  const x = tip.x + PIN > viewport.w ? tip.x - PIN : tip.x;
  return { x, y: tip.y - PIN < 0 ? tip.y : tip.y - PIN, w: PIN, h: PIN };
}

function unionRect(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.w, b.x + b.w);
  const bottom = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: right - x, h: bottom - y };
}

function inflateRect(rect: Rect, pad: number): Rect {
  return { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 };
}

/** Center of `.arrow-flip` in the same coordinate space as `curve` (clamped inside `viewport`). */
export function arrowFlipCenter(curve: ArrowCurve, viewport: Size): Point {
  const dx = curve.end.x - curve.start.x;
  const dy = curve.end.y - curve.start.y;
  const len = Math.hypot(dx, dy);
  const nx = len > 0 ? -dy / len : 0;
  const ny = len > 0 ? dx / len : -1;
  let flipX = curve.midpoint.x + nx * FLIP_OFFSET_PX;
  let flipY = curve.midpoint.y + ny * FLIP_OFFSET_PX;
  if (flipY < 16 || flipY > viewport.h - 16) {
    flipX = curve.midpoint.x - nx * FLIP_OFFSET_PX;
    flipY = curve.midpoint.y - ny * FLIP_OFFSET_PX;
  }
  flipX = Math.max(16, Math.min(viewport.w - 16, flipX));
  flipY = Math.max(16, Math.min(viewport.h - 16, flipY));
  return { x: flipX, y: flipY };
}

/**
 * Everything a note must not cover (inflated for corner resize handles, arrow endpoint/bend
 * handles, and the `.arrow-flip` button), plus the badge alone.
 */
export function markBounds(
  shape: MarkShape,
  layout: MediaLayout,
  viewport: Size,
): { all: Rect; badge: Rect } {
  if (shape.kind === 'pin') {
    const rect = anchorRect(shape, layout);
    const badge = badgeAt({ x: rect.x, y: rect.y + PIN }, viewport);
    return { all: badge, badge };
  }
  if (shape.kind === 'arrow') {
    const from = pctToClientPoint(shape.fromPct, layout);
    const to = pctToClientPoint(shape.toPct, layout);
    const badge = badgeAt(from, viewport);
    const curve = arrowQuadraticPoints(from, to, shape.bend ?? 0, {
      headLength: ARROW_HEAD_LENGTH_PX,
    });
    const curveBounds = inflateRect(anchorRect(shape, layout), ARROW_HANDLE_PAD_PX);
    const flip = arrowFlipCenter(curve, viewport);
    const flipRect: Rect = {
      x: flip.x - FLIP_RADIUS_PX,
      y: flip.y - FLIP_RADIUS_PX,
      w: FLIP_RADIUS_PX * 2,
      h: FLIP_RADIUS_PX * 2,
    };
    return { all: unionRect(unionRect(curveBounds, flipRect), badge), badge };
  }
  const rect = anchorRect(shape, layout);
  const badge = badgeAt(rect, viewport);
  const inflated = inflateRect(rect, BOX_HANDLE_PAD_PX);
  return { all: unionRect(inflated, badge), badge };
}

function shapesEqual(a: MarkShape, b: MarkShape): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'pin' && b.kind === 'pin') {
    return a.pointPct.x === b.pointPct.x && a.pointPct.y === b.pointPct.y;
  }
  if (a.kind === 'box' && b.kind === 'box') {
    return (
      a.bboxPct.x === b.bboxPct.x &&
      a.bboxPct.y === b.bboxPct.y &&
      a.bboxPct.w === b.bboxPct.w &&
      a.bboxPct.h === b.bboxPct.h
    );
  }
  if (a.kind === 'arrow' && b.kind === 'arrow') {
    return (
      a.fromPct.x === b.fromPct.x &&
      a.fromPct.y === b.fromPct.y &&
      a.toPct.x === b.toPct.x &&
      a.toPct.y === b.toPct.y &&
      (a.bend ?? 0) === (b.bend ?? 0)
    );
  }
  return false;
}

function clientToClampedPct(point: Point, layout: MediaLayout): PointPct | null {
  const clamped = clampToMedia(point, layout);
  if (!clamped) return null;
  const hit = clientPointToPct(clamped, layout);
  return hit.ok ? hit.pointPct : null;
}

/** Enough for what fits into the hint, however long the note is. */
const HINT_LENGTH = 160;
const NAME_LENGTH = 240;
/** The hint at its widest, with the gap to the pin. */
const HINT_WIDTH = 276;

const shorten = (text: string, length: number): string =>
  text.length > length ? `${text.slice(0, length).trimEnd()}…` : text;

export function createMarksLayer(options: MarksLayerOptions): MarksLayer {
  const { signal } = options;
  const words = options.strings.pins;
  const toolWords = options.strings.tools;
  const maskLayer = h('div');
  const cropClip = h('div', { class: 'crop-clip', hidden: true });
  const cropFrame = h('div', { class: 'crop' });
  cropClip.append(cropFrame);
  const arrowSvg = svgEl('svg', { class: 'arrow-layer', 'aria-hidden': 'true' });
  const previewGroup = svgEl('g', { class: 'arrow-group arrow-preview' });
  const previewHalo = svgEl('path', {
    class: 'arrow-halo',
    'stroke-width': ARROW_HALO_WIDTH_PX,
  });
  const previewStroke = svgEl('path', {
    class: 'arrow-stroke',
    'stroke-width': ARROW_STROKE_WIDTH_PX,
  });
  previewGroup.append(previewHalo, previewStroke);
  previewGroup.style.display = 'none';
  arrowSvg.append(previewGroup);
  const markLayer = h('div', { role: 'group', 'aria-label': words.list }, arrowSvg);
  const el = h('div', { class: 'marks' }, maskLayer, cropClip, markLayer);

  type ArrowNodes = {
    group: SVGGElement;
    halo: SVGPathElement;
    stroke: SVGPathElement;
    hit: SVGPathElement;
    fromHandle: HTMLButtonElement;
    toHandle: HTMLButtonElement;
    bendHandle: HTMLButtonElement;
    flipBtn: HTMLButtonElement;
  };
  type MarkNode = {
    pin: HTMLButtonElement;
    bubble: HTMLElement;
    note: HTMLElement;
    box: HTMLElement | null;
    resizeHandles: HTMLButtonElement[];
    arrow: ArrowNodes | null;
    shape: MarkShape;
    suppressClick: boolean;
    content: string;
    name: string;
  };
  const nodes = new Map<string, MarkNode>();

  let latestLayout: MediaLayout | null = null;
  let latestSelectable = true;
  let latestDraggableBoxes = true;
  let latestSelected: string | null = null;
  let focusedKey: string | null = null;

  function startPointerDrag(
    target: Element,
    down: PointerEvent,
    handlers: {
      onMove(event: PointerEvent): void;
      onEnd(event: PointerEvent, cancelled: boolean): void;
    },
  ): void {
    const { pointerId } = down;
    const dragLife = new AbortController();
    const dragSignal = AbortSignal.any([signal, dragLife.signal]);
    let lastMove: PointerEvent | null = null;
    let done = false;

    target.setPointerCapture?.(pointerId);

    const onMove = (event: Event) => {
      const pe = event as PointerEvent;
      if (done || pe.pointerId !== pointerId || pe === lastMove) return;
      lastMove = pe;
      handlers.onMove(pe);
    };
    const finish = (cancelled: boolean) => (event: Event) => {
      const pe = event as PointerEvent;
      if (done || pe.pointerId !== pointerId) return;
      done = true;
      dragLife.abort();
      handlers.onEnd(pe, cancelled);
    };

    for (const host of [target, window]) {
      host.addEventListener('pointermove', onMove, { signal: dragSignal });
      host.addEventListener('pointerup', finish(false), { signal: dragSignal });
      host.addEventListener('pointercancel', finish(true), { signal: dragSignal });
    }
  }

  function refreshHandleVisibility(): void {
    for (const [key, node] of nodes) {
      const show = latestSelectable && (key === latestSelected || key === focusedKey);
      for (const handle of node.resizeHandles) handle.hidden = !show;
      if (node.arrow) {
        node.arrow.fromHandle.hidden = !show;
        node.arrow.toHandle.hidden = !show;
        node.arrow.bendHandle.hidden = !show;
        node.arrow.flipBtn.hidden = !show;
      }
    }
  }

  function keyOfTarget(target: EventTarget | null): string | null {
    if (!(target instanceof Node)) return null;
    for (const [key, node] of nodes) {
      if (
        node.pin.contains(target) ||
        node.box?.contains(target) ||
        node.resizeHandles.some((handle) => handle.contains(target)) ||
        (node.arrow &&
          (node.arrow.fromHandle.contains(target) ||
            node.arrow.toHandle.contains(target) ||
            node.arrow.bendHandle.contains(target) ||
            node.arrow.flipBtn.contains(target)))
      ) {
        return key;
      }
    }
    return null;
  }

  markLayer.addEventListener(
    'focusin',
    (event) => {
      focusedKey = keyOfTarget(event.target);
      refreshHandleVisibility();
    },
    { signal },
  );
  markLayer.addEventListener(
    'focusout',
    (event) => {
      const next = keyOfTarget(event.relatedTarget);
      if (next !== focusedKey) {
        focusedKey = next;
        refreshHandleVisibility();
      }
    },
    { signal },
  );

  function nodeFor(mark: Mark): MarkNode {
    const existing = nodes.get(mark.key);
    if (existing && existing.shape.kind === mark.shape.kind) return existing;
    if (existing) drop(mark.key);

    const bubble = h('span', { class: 'bubble' });
    const note = h('span', { class: 'pin-note' });
    const pin = h('button', { type: 'button', class: 'pin' }, bubble, note);
    setAttr(pin, 'data-instant', mark.isInstant ?? false);

    const box = mark.shape.kind === 'box' ? h('div', { class: 'box' }) : null;
    const resizeHandles: HTMLButtonElement[] = box
      ? CORNERS.map((corner) =>
          h('button', {
            type: 'button',
            class: 'resize-handle',
            'data-corner': corner,
            'aria-label': toolWords.resizeArea,
            hidden: true,
          }),
        )
      : [];
    if (box) box.append(...resizeHandles);

    let arrow: ArrowNodes | null = null;
    if (mark.shape.kind === 'arrow') {
      const halo = svgEl('path', { class: 'arrow-halo', 'stroke-width': ARROW_HALO_WIDTH_PX });
      const stroke = svgEl('path', {
        class: 'arrow-stroke',
        'stroke-width': ARROW_STROKE_WIDTH_PX,
      });
      const hit = svgEl('path', { class: 'arrow-hit' });
      const group = svgEl('g', { class: 'arrow-group' });
      group.append(halo, stroke, hit);
      const fromHandle = h('button', {
        type: 'button',
        class: 'arrow-handle',
        'data-handle': 'from',
        'aria-label': toolWords.moveArrowStart,
        hidden: true,
      });
      const toHandle = h('button', {
        type: 'button',
        class: 'arrow-handle',
        'data-handle': 'to',
        'aria-label': toolWords.moveArrowEnd,
        hidden: true,
      });
      const bendHandle = h('button', {
        type: 'button',
        class: 'arrow-handle',
        'data-handle': 'bend',
        'aria-label': toolWords.bendArrow,
        title: toolWords.bendArrow,
        hidden: true,
      });
      const flipBtn = h(
        'button',
        {
          type: 'button',
          class: 'arrow-flip',
          'aria-label': toolWords.flipArrow,
          title: toolWords.flipArrow,
          hidden: true,
        },
        icon('flip'),
      );
      arrow = { group, halo, stroke, hit, fromHandle, toHandle, bendHandle, flipBtn };
    }

    const node: MarkNode = {
      pin,
      bubble,
      note,
      box,
      resizeHandles,
      arrow,
      shape: mark.shape,
      suppressClick: false,
      content: '',
      name: '',
    };

    // Looked up at event time, because `rename` changes the key of a saved draft.
    const withKey = (run: (key: string) => void) => {
      const key = [...nodes].find(([, value]) => value === node)?.[0];
      if (key !== undefined) run(key);
    };

    pin.addEventListener(
      'click',
      (event) => {
        if (node.suppressClick && event.detail !== 0) {
          node.suppressClick = false;
          return;
        }
        node.suppressClick = false;
        withKey((key) => options.onSelect(key, event.detail === 0));
      },
      { signal },
    );

    pin.addEventListener(
      'pointerdown',
      (event) => {
        if (
          event.button !== 0 ||
          !event.isPrimary ||
          !latestSelectable ||
          !latestLayout ||
          node.shape.kind !== 'pin' ||
          !options.onShapeCommit
        ) {
          return;
        }
        event.stopPropagation();
        const startClient = { x: event.clientX, y: event.clientY };
        const startShape = node.shape;
        let moved = false;
        let latest: MarkShape = startShape;
        startPointerDrag(pin, event, {
          onMove(pe) {
            if (
              !moved &&
              Math.hypot(pe.clientX - startClient.x, pe.clientY - startClient.y) < DRAG_THRESHOLD_PX
            ) {
              return;
            }
            moved = true;
            setAttr(pin, 'data-dragging', true);
            const raw = { x: pe.clientX, y: pe.clientY };
            const snapped = options.resolveSnapPoint?.(raw, pe.altKey, 'center') ?? raw;
            const pct = latestLayout && clientToClampedPct(snapped, latestLayout);
            if (!pct) return;
            latest = { kind: 'pin', pointPct: pct };
            withKey((key) => options.onShapePreview?.(key, latest));
          },
          onEnd(_pe, cancelled) {
            setAttr(pin, 'data-dragging', false);
            if (!moved) return;
            node.suppressClick = true;
            setTimeout(() => {
              node.suppressClick = false;
            }, 0);
            withKey((key) => {
              if (cancelled || shapesEqual(latest, startShape)) {
                options.onShapePreview?.(key, startShape);
              } else {
                options.onShapeCommit?.(key, latest, startShape);
              }
            });
          },
        });
      },
      { signal },
    );

    pin.addEventListener(
      'keydown',
      (event) => {
        // The key that saved the comment is still down when the focus arrives here.
        if (event.key === 'Enter' && event.repeat) event.preventDefault();
        if (
          event.key === 'ArrowUp' ||
          event.key === 'ArrowDown' ||
          event.key === 'ArrowLeft' ||
          event.key === 'ArrowRight'
        ) {
          if (!latestSelectable || !options.onNudge) return;
          event.preventDefault();
          event.stopPropagation();
          const step = event.shiftKey ? 5 : 0.5;
          const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
          const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
          withKey((key) => options.onNudge?.(key, dx, dy));
          return;
        }
        if (event.key !== 'Delete' && event.key !== 'Backspace') return;
        event.preventDefault();
        withKey(options.onRemove);
      },
      { signal },
    );

    if (box) {
      box.addEventListener(
        'pointerdown',
        (event) => {
          if (
            event.target !== box ||
            event.button !== 0 ||
            !event.isPrimary ||
            !latestSelectable ||
            !latestDraggableBoxes ||
            !latestLayout ||
            node.shape.kind !== 'box' ||
            !options.onShapeCommit
          ) {
            return;
          }
          event.stopPropagation();
          event.preventDefault();
          const startClient = { x: event.clientX, y: event.clientY };
          const startPct = clientToClampedPct(startClient, latestLayout);
          if (!startPct) return;
          const startShape = node.shape;
          let moved = false;
          let latest: MarkShape = startShape;
          startPointerDrag(box, event, {
            onMove(pe) {
              if (
                !moved &&
                Math.hypot(pe.clientX - startClient.x, pe.clientY - startClient.y) <
                  DRAG_THRESHOLD_PX
              ) {
                return;
              }
              moved = true;
              setAttr(box, 'data-dragging', true);
              const curPct = latestLayout && clientToClampedPct({ x: pe.clientX, y: pe.clientY }, latestLayout);
              if (!curPct) return;
              latest = nudgeShape(startShape, curPct.x - startPct.x, curPct.y - startPct.y);
              withKey((key) => options.onShapePreview?.(key, latest));
            },
            onEnd(_pe, cancelled) {
              setAttr(box, 'data-dragging', false);
              if (!moved) {
                if (!cancelled) withKey((key) => options.onSelect(key, false));
                return;
              }
              withKey((key) => {
                if (cancelled || shapesEqual(latest, startShape)) {
                  options.onShapePreview?.(key, startShape);
                } else {
                  options.onShapeCommit?.(key, latest, startShape);
                }
              });
            },
          });
        },
        { signal },
      );

      resizeHandles.forEach((handle, idx) => {
        const corner = CORNERS[idx]!;
        handle.addEventListener(
          'pointerdown',
          (event) => {
            if (
              event.button !== 0 ||
              !event.isPrimary ||
              !latestSelectable ||
              !latestLayout ||
              node.shape.kind !== 'box' ||
              !options.onShapeCommit
            ) {
              return;
            }
            event.stopPropagation();
            event.preventDefault();
            const startShape = node.shape;
            let moved = false;
            let latest: MarkShape = startShape;
            startPointerDrag(handle, event, {
              onMove(pe) {
                const pct =
                  latestLayout && clientToClampedPct({ x: pe.clientX, y: pe.clientY }, latestLayout);
                if (!pct) return;
                moved = true;
                latest = {
                  kind: 'box',
                  bboxPct: resizeBox(startShape.bboxPct, corner, pct, MIN_BOX_PCT),
                };
                withKey((key) => options.onShapePreview?.(key, latest));
              },
              onEnd(_pe, cancelled) {
                if (!moved) return;
                withKey((key) => {
                  if (cancelled || shapesEqual(latest, startShape)) {
                    options.onShapePreview?.(key, startShape);
                  } else {
                    options.onShapeCommit?.(key, latest, startShape);
                  }
                });
              },
            });
          },
          { signal },
        );
      });
    }

    if (arrow) {
      arrow.hit.addEventListener(
        'pointerdown',
        (event) => {
          if (
            event.button !== 0 ||
            !event.isPrimary ||
            !latestSelectable ||
            !latestLayout ||
            node.shape.kind !== 'arrow' ||
            !options.onShapeCommit
          ) {
            return;
          }
          event.stopPropagation();
          event.preventDefault();
          const startClient = { x: event.clientX, y: event.clientY };
          const startPct = clientToClampedPct(startClient, latestLayout);
          if (!startPct) return;
          const startShape = node.shape;
          let moved = false;
          let latest: MarkShape = startShape;
          startPointerDrag(arrow.hit, event, {
            onMove(pe) {
              if (
                !moved &&
                Math.hypot(pe.clientX - startClient.x, pe.clientY - startClient.y) <
                  DRAG_THRESHOLD_PX
              ) {
                return;
              }
              moved = true;
              const curPct =
                latestLayout && clientToClampedPct({ x: pe.clientX, y: pe.clientY }, latestLayout);
              if (!curPct) return;
              latest = nudgeShape(startShape, curPct.x - startPct.x, curPct.y - startPct.y);
              withKey((key) => options.onShapePreview?.(key, latest));
            },
            onEnd(_pe, cancelled) {
              if (!moved) {
                if (!cancelled) withKey((key) => options.onSelect(key, false));
                return;
              }
              withKey((key) => {
                if (cancelled || shapesEqual(latest, startShape)) {
                  options.onShapePreview?.(key, startShape);
                } else {
                  options.onShapeCommit?.(key, latest, startShape);
                }
              });
            },
          });
        },
        { signal },
      );

      for (const endKey of ['from', 'to'] as const) {
        const handle = endKey === 'from' ? arrow.fromHandle : arrow.toHandle;
        handle.addEventListener(
          'pointerdown',
          (event) => {
            if (
              event.button !== 0 ||
              !event.isPrimary ||
              !latestSelectable ||
              !latestLayout ||
              node.shape.kind !== 'arrow' ||
              !options.onShapeCommit
            ) {
              return;
            }
            event.stopPropagation();
            event.preventDefault();
            const startShape = node.shape;
            let moved = false;
            let latest: MarkShape = startShape;
            startPointerDrag(handle, event, {
              onMove(pe) {
                const raw = { x: pe.clientX, y: pe.clientY };
                const snapped = options.resolveSnapPoint?.(raw, pe.altKey, 'edge') ?? raw;
                const pct = latestLayout && clientToClampedPct(snapped, latestLayout);
                if (!pct) return;
                moved = true;
                latest =
                  endKey === 'from'
                    ? { ...startShape, fromPct: pct }
                    : { ...startShape, toPct: pct };
                withKey((key) => options.onShapePreview?.(key, latest));
              },
              onEnd(_pe, cancelled) {
                if (!moved) return;
                withKey((key) => {
                  if (cancelled || shapesEqual(latest, startShape)) {
                    options.onShapePreview?.(key, startShape);
                  } else {
                    options.onShapeCommit?.(key, latest, startShape);
                  }
                });
              },
            });
          },
          { signal },
        );
      }

      arrow.bendHandle.addEventListener(
        'pointerdown',
        (event) => {
          if (
            event.button !== 0 ||
            !event.isPrimary ||
            !latestSelectable ||
            !latestLayout ||
            node.shape.kind !== 'arrow' ||
            !options.onShapeCommit
          ) {
            return;
          }
          event.stopPropagation();
          event.preventDefault();
          const startShape = node.shape;
          const startPx = pctToClientPoint(startShape.fromPct, latestLayout);
          const endPx = pctToClientPoint(startShape.toPct, latestLayout);
          const dx = endPx.x - startPx.x;
          const dy = endPx.y - startPx.y;
          const chord = Math.hypot(dx, dy);
          if (chord <= 1e-6) return;
          const mx = (startPx.x + endPx.x) / 2;
          const my = (startPx.y + endPx.y) / 2;
          const nx = -dy / chord;
          const ny = dx / chord;
          let moved = false;
          let latest: MarkShape = startShape;
          startPointerDrag(arrow.bendHandle, event, {
            onMove(pe) {
              const sagitta = (pe.clientX - mx) * nx + (pe.clientY - my) * ny;
              const rawBend = Math.max(
                -MAX_ARROW_BEND,
                Math.min(MAX_ARROW_BEND, (sagitta / chord) * 100),
              );
              const bend = Math.abs(rawBend) < 1.5 ? 0 : Math.round(rawBend * 10) / 10;
              moved = true;
              latest =
                bend === 0
                  ? {
                      kind: 'arrow',
                      fromPct: { ...startShape.fromPct },
                      toPct: { ...startShape.toPct },
                    }
                  : {
                      kind: 'arrow',
                      fromPct: { ...startShape.fromPct },
                      toPct: { ...startShape.toPct },
                      bend,
                    };
              withKey((key) => options.onShapePreview?.(key, latest));
            },
            onEnd(_pe, cancelled) {
              if (!moved) return;
              withKey((key) => {
                if (cancelled || shapesEqual(latest, startShape)) {
                  options.onShapePreview?.(key, startShape);
                } else {
                  options.onShapeCommit?.(key, latest, startShape);
                }
              });
            },
          });
        },
        { signal },
      );

      arrow.bendHandle.addEventListener(
        'dblclick',
        (event) => {
          event.stopPropagation();
          if (
            !latestSelectable ||
            node.shape.kind !== 'arrow' ||
            !node.shape.bend ||
            !options.onShapeCommit
          ) {
            return;
          }
          const startShape = node.shape;
          const straight: MarkShape = {
            kind: 'arrow',
            fromPct: { ...startShape.fromPct },
            toPct: { ...startShape.toPct },
          };
          withKey((key) => options.onShapeCommit?.(key, straight, startShape));
        },
        { signal },
      );

      arrow.flipBtn.addEventListener(
        'click',
        (event) => {
          event.stopPropagation();
          if (!latestSelectable || node.shape.kind !== 'arrow' || !options.onShapeCommit) return;
          const startShape = node.shape;
          withKey((key) => options.onShapeCommit?.(key, flipArrow(startShape), startShape));
        },
        { signal },
      );

      arrowSvg.insertBefore(arrow.group, previewGroup);
      markLayer.append(arrow.fromHandle, arrow.toHandle, arrow.bendHandle, arrow.flipBtn);
    }

    if (box) markLayer.append(box);
    markLayer.append(pin);
    nodes.set(mark.key, node);
    return node;
  }

  function drop(key: string): void {
    const node = nodes.get(key);
    if (!node) return;
    node.pin.remove();
    node.box?.remove();
    if (node.arrow) {
      node.arrow.group.remove();
      node.arrow.fromHandle.remove();
      node.arrow.toHandle.remove();
      node.arrow.bendHandle.remove();
      node.arrow.flipBtn.remove();
    }
    if (focusedKey === key) focusedKey = null;
    nodes.delete(key);
  }

  return {
    el,
    rename(from, to) {
      const node = nodes.get(from);
      if (!node) return;
      nodes.delete(from);
      nodes.set(to, node);
      if (focusedKey === from) focusedKey = to;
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
    update({
      marks,
      masks,
      masksEditable,
      selectable,
      draggableBoxes = selectable,
      editing = false,
      selected,
      crop,
      previewArrow = null,
      layout,
      viewport,
      origin,
    }) {
      latestLayout = layout;
      latestSelectable = selectable;
      latestDraggableBoxes = draggableBoxes;
      latestSelected = selected;
      for (const key of [...nodes.keys()]) if (!marks.some((mark) => mark.key === key)) drop(key);
      el.hidden = layout === null;
      setAttr(el, 'data-passive', !selectable);
      setAttr(el, 'data-editing', editing);
      if (!layout) return;
      const local = (rect: Rect): Rect => ({ ...rect, x: rect.x - origin.x, y: rect.y - origin.y });

      if (previewArrow) {
        const fromPt = pctToClientPoint(previewArrow.fromPct, layout);
        const toPt = pctToClientPoint(previewArrow.toPct, layout);
        const curve = arrowQuadraticPoints(
          { x: fromPt.x - origin.x, y: fromPt.y - origin.y },
          { x: toPt.x - origin.x, y: toPt.y - origin.y },
          previewArrow.bend ?? 0,
          { headLength: ARROW_HEAD_LENGTH_PX },
        );
        const d = arrowPathD(curve);
        previewHalo.setAttribute('d', d);
        previewStroke.setAttribute('d', d);
        previewGroup.style.display = '';
      } else {
        previewGroup.style.display = 'none';
      }

      for (const mark of marks) {
        const node = nodeFor(mark);
        node.shape = mark.shape;
        const { pin, bubble, note, box, arrow } = node;
        const isBox = mark.shape.kind === 'box';
        const isArrow = mark.shape.kind === 'arrow';
        const isSelected = mark.key === selected;
        const showHandles = selectable && (isSelected || mark.key === focusedKey);

        let tip: Point;
        if (mark.shape.kind === 'arrow') {
          const fromPt = pctToClientPoint(mark.shape.fromPct, layout);
          tip = { x: fromPt.x, y: fromPt.y };
        } else {
          const rect = anchorRect(mark.shape, layout);
          tip = { x: rect.x, y: isBox ? rect.y : rect.y + PIN };
        }

        const badge = badgeAt(tip, viewport);
        moveTo(pin, badge.x - origin.x, badge.y - origin.y);
        setAttr(pin, 'data-flip-x', badge.x < tip.x);
        setAttr(pin, 'data-flip-y', badge.y === tip.y);
        const isLeft = badge.x + PIN + HINT_WIDTH > viewport.w && badge.x > viewport.w / 2;
        setAttr(pin, 'data-flip-note', isLeft);
        // Whatever is left beside it in a narrow window.
        const hintRoom = (isLeft ? badge.x : viewport.w - badge.x - PIN) - 16;
        note.style.maxWidth = `${Math.min(HINT_WIDTH, hintRoom)}px`;
        setAttr(pin, 'data-selected', isSelected);
        setAttr(
          pin,
          'data-draggable',
          selectable && mark.shape.kind === 'pin' && options.onShapeCommit !== undefined,
        );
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

        if (box && mark.shape.kind === 'box') {
          fitTo(box, local(anchorRect(mark.shape, layout)));
          setAttr(box, 'data-selected', isSelected);
          setAttr(box, 'data-draggable', selectable && draggableBoxes && options.onShapeCommit !== undefined);
          for (const handle of node.resizeHandles) handle.hidden = !showHandles;
        }

        if (arrow && isArrow && mark.shape.kind === 'arrow') {
          const fromPt = pctToClientPoint(mark.shape.fromPct, layout);
          const toPt = pctToClientPoint(mark.shape.toPct, layout);
          const start = { x: fromPt.x - origin.x, y: fromPt.y - origin.y };
          const end = { x: toPt.x - origin.x, y: toPt.y - origin.y };
          const curve = arrowQuadraticPoints(start, end, mark.shape.bend ?? 0, {
            headLength: ARROW_HEAD_LENGTH_PX,
          });
          const d = arrowPathD(curve);
          arrow.halo.setAttribute('d', d);
          arrow.stroke.setAttribute('d', d);
          arrow.hit.setAttribute('d', d);
          setAttr(arrow.group, 'data-selected', isSelected);

          moveTo(arrow.fromHandle, curve.start.x, curve.start.y);
          moveTo(arrow.toHandle, curve.end.x, curve.end.y);
          moveTo(arrow.bendHandle, curve.midpoint.x, curve.midpoint.y);

          const flip = arrowFlipCenter(curve, viewport);
          moveTo(arrow.flipBtn, flip.x, flip.y);

          arrow.fromHandle.hidden = !showHandles;
          arrow.toHandle.hidden = !showHandles;
          arrow.bendHandle.hidden = !showHandles;
          arrow.flipBtn.hidden = !showHandles;
        }
      }

      maskLayer.replaceChildren(
        ...masks.map((mask, index) => {
          const node = h('div', { class: 'mask' });
          fitTo(node, local(bboxPctToClientRect(mask, layout)));
          if (masksEditable) {
            const remove = iconButton('trash', toolWords.removeArea(index + 1));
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
