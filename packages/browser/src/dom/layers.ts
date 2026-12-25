import type { Point } from '@ua/core';
import type { ElementReader, Paint } from './reader.js';
import { isTransparent } from './style.js';
import {
  composedParent,
  containsDeep,
  deepElementsFromPoint,
  outermostSvg,
  rectContains,
  rectOf,
} from './tree.js';

/**
 * What a person sees and what a click hits are two different things: hit testing leaves out
 * `pointer-events: none` and inert elements. The functions here look at the page as it is painted.
 */

type Root = Document | ShadowRoot;

const EVERYTHING = '*, *::before, *::after { pointer-events: auto !important }';

/**
 * Lets hit testing find elements with `pointer-events: none` while `fn` runs, so that the browser
 * itself tells the paint order. A constructed style sheet changes no node, so the page's mutation
 * observers stay silent. Inert elements and an inline `none !important` still cannot be found; the
 * latter keeps the overlay of the annotator itself out.
 */
export function withAllHittable<T>(doc: Document, shadowRoots: Iterable<ShadowRoot>, fn: () => T): T {
  const adopted: Root[] = [];
  let sheet: CSSStyleSheet | undefined;
  try {
    const { CSSStyleSheet: Sheet } = doc.defaultView ?? globalThis;
    sheet = new Sheet();
    // Both are needed: `!important` in a layer beats the same outside, and specificity does not
    // count between the two.
    sheet.replaceSync(`${EVERYTHING} @layer { ${EVERYTHING} }`);
    for (const root of new Set<Root>([doc, ...shadowRoots])) {
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
      adopted.push(root);
    }
  } catch {
    // Callers treat what is painted but not found as possibly on top.
  }
  try {
    return fn();
  } finally {
    for (const root of adopted) {
      root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => s !== sheet);
    }
  }
}

/** One thing painted, or able to be painted, at a point. */
export type Layer = { element: Element; paint: Paint };

const isShape = (element: Element) => element.namespaceURI === 'http://www.w3.org/2000/svg';

/** Shapes that only catch clicks are common in charts. */
function isShapePainted(shape: Element): boolean {
  if (shape.localName === 'image' || shape.localName === 'use') return true;
  const css = getComputedStyle(shape);
  const isBlank = (kind: 'fill' | 'stroke') => {
    const value = css.getPropertyValue(kind);
    const isClear = value === 'none' || isTransparent(value);
    return isClear || css.getPropertyValue(`${kind}-opacity`) === '0';
  };
  return !(isBlank('fill') && isBlank('stroke'));
}

/** Top first. Call it inside `withAllHittable`. An svg counts as painted where a shape is. */
export function layersAt(root: Root, point: Point, reader: ElementReader): Layer[] {
  const found = deepElementsFromPoint(root, point);
  const layers: Layer[] = [];
  found.forEach((element, i) => {
    const target = outermostSvg(element);
    if (!reader.isShown(target)) return;
    let paint: Paint;
    if (target !== element) {
      const isPainted = isShape(element)
        ? element.localName !== 'foreignObject' && isShapePainted(element)
        : reader.paintAt(element, point) !== null;
      paint = isPainted && reader.isVisible(element) ? 'solid' : null;
    } else if (target.localName === 'svg') paint = reader.hasFill(target) ? 'solid' : null;
    else {
      // The browser lists an element twice when its children lie between its background and its
      // text or a pseudo-element.
      const isFront = found.indexOf(element, i + 1) > 0;
      const isBack = found.indexOf(element) < i;
      paint = reader.paintAt(element, point, isFront ? 'front' : isBack ? 'box' : 'all');
    }
    const previous = layers.at(-1);
    if (previous?.element === target) previous.paint ??= paint;
    else layers.push({ element: target, paint });
  });
  return layers;
}

const CONTROL =
  'a[href], button, summary, label, option, input, select, textarea, [role="button"], [role="link"], ' +
  '[role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="switch"], [role="radio"]';

export type Target = {
  element: Element;
  /** What is seen at the point is this element or a part of it, without any doubt. */
  isSure: boolean;
  /** The other candidate when not sure. */
  other?: Element;
};

/** Compares the topmost visible layer with the element that a click would hit. */
export function chooseTarget(clicked: Element | undefined, layers: readonly Layer[]): Target | null {
  const at = layers.findIndex(({ paint }) => paint !== null);
  const seen = layers[at];
  if (!seen) return clicked ? { element: clicked, isSure: true } : null;
  const { element, paint } = seen;
  if (!clicked) return { element, isSure: false };
  // An icon or a label inside a control belongs to it. Any other container says too little.
  if (containsDeep(clicked, element) && clicked.matches(CONTROL)) {
    return { element: clicked, isSure: true };
  }
  if (containsDeep(element, clicked)) {
    const isBehind = layers.findIndex((layer) => layer.element === clicked) < at;
    if (isBehind) return { element: clicked, isSure: true };
  }
  if (element !== clicked) return { element, isSure: false, other: clicked };
  if (paint === 'solid') return { element, isSure: true };
  const below = layers
    .slice(at + 1)
    .find((l) => l.paint !== null && l.element !== element && !containsDeep(l.element, element));
  return below ? { element, isSure: false, other: below.element } : { element, isSure: true };
}

function isInert(element: Element): boolean {
  for (let e: Element | undefined = element; e; e = composedParent(e)?.element) {
    if (e.hasAttribute('inert')) return true;
  }
  return false;
}

function closestMatch(element: Element | undefined, selector: string): Element | undefined {
  for (let e = element; e; e = composedParent(e)?.element) {
    try {
      if (e.matches(selector)) return e;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Whether an ancestor cuts the element off at this point, as in a collapsed section. */
function isClippedAt(element: Element, point: Point, reader: ElementReader): boolean {
  let { position } = getComputedStyle(element);
  for (let e = composedParent(element)?.element; e; e = composedParent(e)?.element) {
    const own = getComputedStyle(e).position;
    const escapes = position === 'fixed' || (position === 'absolute' && own === 'static');
    if (!escapes && reader.style(e).clips && !rectContains(rectOf(e), point)) return true;
    if (own !== 'static' && position !== 'fixed') position = own;
  }
  return false;
}

/**
 * Whether `element`, which hit testing did not find at the point, may still be painted above
 * `target`. Call it inside `withAllHittable`: what is not found even then is either not painted
 * there, or excluded from hit testing for good.
 */
export function mayCover(element: Element, target: Element, point: Point, reader: ElementReader): boolean {
  if (containsDeep(element, target)) return false;
  if (containsDeep(target, element) && target.matches(CONTROL)) return false;
  const modal = closestMatch(target, 'dialog:modal');
  const isBlocked =
    modal && modal !== element && !containsDeep(modal, element)
      ? // The page lies below the modal; only another member of the top layer can be above it.
        closestMatch(element, ':popover-open') !== undefined
      : isInert(element) || getComputedStyle(element).pointerEvents === 'none';
  return (
    isBlocked &&
    reader.isShown(element) &&
    reader.paintAt(element, point) !== null &&
    !isClippedAt(element, point, reader)
  );
}
