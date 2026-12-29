import type { Point, Rect } from '@ua/core';
import { isGeneratedId } from './describe.js';
import { chooseTarget, layersAt, withAllHittable } from './layers.js';
import { ElementReader } from './reader.js';
import { isTransparent } from './style.js';
import {
  containsDeep,
  deepElementsFromPoint,
  isElement,
  outermostSvg,
  rectOf,
  renderedChildren,
  unionRects,
} from './tree.js';

export type MagneticTarget = {
  element: Element;
  rect: Rect;
  tagName: string;
  label: string;
  /** Top, right, bottom, left midpoints of `rect` in viewport CSS pixels. */
  edgeMidpoints: [Point, Point, Point, Point];
};

export type FindMagneticTargetOptions = {
  document?: Document;
  ignoreHost?: Element;
  maxDepth?: number;
};

const DEFAULT_MAX_DEPTH = 16;
const TEXT_BOUNDS_NODE_BUDGET = 200;
const MAX_LABEL_TEXT = 24;

/** Elements whose visible box should stay intact instead of shrinking to inner text ranges. */
const BOX_ELEMENTS = new Set([
  'button',
  'input',
  'select',
  'textarea',
  'img',
  'svg',
  'canvas',
  'video',
  'audio',
  'iframe',
  'frame',
  'embed',
  'object',
  'hr',
  'progress',
  'meter',
]);

function hasVisibleBorder(css: CSSStyleDeclaration): boolean {
  return ['top', 'right', 'bottom', 'left'].some((side) => {
    const style = css.getPropertyValue(`border-${side}-style`);
    if (style === '' || style === 'none' || style === 'hidden') return false;
    const color = css.getPropertyValue(`border-${side}-color`);
    if (isTransparent(color)) return false;
    return (Number.parseFloat(css.getPropertyValue(`border-${side}-width`)) || 0) > 0;
  });
}

function hasPaintedBox(element: Element, reader: ElementReader): boolean {
  if (BOX_ELEMENTS.has(element.localName)) return true;
  if (reader.hasFill(element)) return true;
  const css = getComputedStyle(element);
  if (hasVisibleBorder(css)) return true;
  const shadow = css.boxShadow;
  return shadow !== '' && shadow !== 'none';
}

function intersectRect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

function textNodeRects(node: Node): Rect[] {
  const doc = node.ownerDocument;
  if (!doc) return [];
  const range = doc.createRange();
  range.selectNodeContents(node);
  const rects: Rect[] = [];
  for (const r of range.getClientRects()) {
    if (r.width > 0 && r.height > 0) rects.push({ x: r.x, y: r.y, w: r.width, h: r.height });
  }
  if (rects.length > 0) return rects;
  const bound = rectOf(range);
  return bound.w > 0 && bound.h > 0 ? [bound] : [];
}

/**
 * Tight visible box of `element`: elements with a painted box (background, border, shadow, or
 * replaced/control semantics) keep their full CSS rect, while unboxed text wrappers tighten around
 * their visible text-range and inline-box bounds.
 */
export function seenBoxOf(element: Element, reader: ElementReader = new ElementReader()): Rect {
  const own = rectOf(element);
  if (own.w > 0 && own.h > 0 && hasPaintedBox(element, reader)) return own;

  const rects: Rect[] = [];
  let budget = TEXT_BOUNDS_NODE_BUDGET;
  const walk = (el: Element) => {
    const style = reader.style(el);
    if (!style.rendered || style.concealed || style.skipsContent) return;
    for (const child of renderedChildren(el)) {
      if (budget-- <= 0) return;
      if (child.nodeType === 3) {
        if (style.visible && !style.glyphless && /\S/.test(child.nodeValue ?? '')) {
          rects.push(...textNodeRects(child));
        }
      } else if (isElement(child)) {
        if (hasPaintedBox(child, reader)) {
          const childRect = rectOf(child);
          if (reader.isShown(child, childRect)) rects.push(childRect);
        } else {
          walk(child);
        }
      }
    }
  };
  walk(element);

  const tight = unionRects(rects);
  if (!tight) return own;
  if (own.w > 0 && own.h > 0 && reader.style(element).clips) {
    return intersectRect(tight, own) ?? own;
  }
  return tight;
}

function collectShadowRoots(
  root: Document | ShadowRoot,
  point: Point,
  ignoreHost: Element | undefined,
  maxDepth: number,
  out: Set<ShadowRoot>,
  depth = 0,
): void {
  if (depth >= maxDepth) return;
  for (const el of root.elementsFromPoint(point.x, point.y)) {
    if (el.getRootNode() !== root) continue;
    if (ignoreHost && (el === ignoreHost || containsDeep(ignoreHost, el))) continue;
    if (el.shadowRoot && !out.has(el.shadowRoot)) {
      out.add(el.shadowRoot);
      collectShadowRoots(el.shadowRoot, point, ignoreHost, maxDepth, out, depth + 1);
    }
  }
}

function formatTargetLabel(element: Element, reader: ElementReader): string {
  const tagName = element.localName;
  const facts = reader.facts(element);
  if (facts.isPrivate) return tagName;
  if (facts.id && !isGeneratedId(facts.id)) return `${tagName}#${facts.id}`;
  if (facts.testId) return `${tagName}[${facts.testId}]`;
  const hint = facts.ariaLabel ?? (facts.text || undefined);
  if (hint) {
    const short = hint.length <= MAX_LABEL_TEXT ? hint : `${hint.slice(0, MAX_LABEL_TEXT - 1)}…`;
    return `${tagName} "${short}"`;
  }
  return tagName;
}

function midpointsOf(rect: Rect): [Point, Point, Point, Point] {
  return [
    { x: rect.x + rect.w / 2, y: rect.y },
    { x: rect.x + rect.w, y: rect.y + rect.h / 2 },
    { x: rect.x + rect.w / 2, y: rect.y + rect.h },
    { x: rect.x, y: rect.y + rect.h / 2 },
  ];
}

/**
 * Finds the best live page element under `point` for magnetic hover highlighting and edge-midpoint
 * snapping, ignoring the annotator's own host and document background elements (`html`/`body`).
 */
export function findMagneticTarget(
  point: Point,
  options: FindMagneticTargetOptions = {},
): MagneticTarget | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  const { document: doc = document, ignoreHost, maxDepth = DEFAULT_MAX_DEPTH } = options;
  const isIgnored = (el: Element): boolean =>
    el.localName === 'html' ||
    el.localName === 'body' ||
    (ignoreHost !== undefined && (el === ignoreHost || containsDeep(ignoreHost, el)));

  const reader = new ElementReader();
  const clickable = deepElementsFromPoint(doc, point)
    .map(outermostSvg)
    .filter((el) => !isIgnored(el) && reader.isShown(el));

  const shadowRoots = new Set<ShadowRoot>();
  collectShadowRoots(doc, point, ignoreHost, maxDepth, shadowRoots);

  const chosen = withAllHittable(doc, shadowRoots, () => {
    const layers = layersAt(doc, point, reader).filter(({ element }) => !isIgnored(element));
    return chooseTarget(clickable[0], layers);
  });

  if (!chosen || isIgnored(chosen.element)) return null;
  const rect = seenBoxOf(chosen.element, reader);
  if (!(rect.w > 0 && rect.h > 0)) return null;

  return {
    element: chosen.element,
    rect,
    tagName: chosen.element.localName,
    label: formatTargetLabel(chosen.element, reader),
    edgeMidpoints: midpointsOf(rect),
  };
}
