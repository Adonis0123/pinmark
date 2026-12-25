import type { Point, Rect, RedactionMaskRect } from '@ua/core';
import { withAllHittable } from './layers.js';
import { ElementReader } from './reader.js';
import type { ElementFacts, PaintKind } from './reader.js';
import { findPrivacyRects, frameHost, isCrossOriginFrame } from './sensitive.js';
import {
  composedParent,
  deepElementsFromPoint,
  isElement,
  nthOfType,
  outermostSvg,
  rectOf,
} from './tree.js';
import { measureViewport } from './viewport.js';
import type { ViewportSize } from './viewport.js';

/**
 * What the element looked like. Elements have it that were visible, and either clickable or painting
 * something themselves.
 */
export type SnapshotDetails = ElementFacts & {
  /** What the element itself paints. Left out for a mere container, whose loss nobody notices. */
  paint?: PaintKind;
  /** Viewport CSS pixels. */
  rect: Rect;
  /**
   * Indexes of nodes seen below this one, sampled at the centre of either. Ancestors and
   * descendants are left out.
   */
  over?: number[];
  crossOriginFrame?: { host?: string };
};

/** One step of the structural path, which starts at the document element. */
export type SnapshotNode = {
  /** Index in `DomSnapshot.nodes`, always smaller than the node's own; -1 for the root. */
  parentIndex: number;
  /** The node sits in the parent's shadow root. */
  inShadow?: true;
  tag: string;
  /** 1-based position among siblings with the same tag. */
  nth: number;
  details?: SnapshotDetails;
};

/** Plain JSON, in document order. Holds no references to page elements. */
export type DomSnapshot = {
  capturedAt: number;
  viewport: ViewportSize;
  scroll: Point;
  nodes: SnapshotNode[];
  /** The node budget ran out, so visible elements may be missing. */
  truncated: boolean;
  /** Set by `recheckSnapshot` when the page moved while the screenshot was taken. */
  stale: boolean;
  /** Percent of the viewport, ready to use as `redactionMasks`. Not limited by the budget. */
  sensitiveRects: RedactionMaskRect[];
  /**
   * Percent of the viewport. Content that could not be searched for private fields, because it sits
   * in a closed shadow root. Not blacked out; the user should be asked to look at it.
   */
  uninspectableRects: RedactionMaskRect[];
};

export type PrepareSnapshotOptions = {
  /** Default 2000. */
  maxNodes?: number;
};

export type RecheckSnapshotOptions = {
  document?: Document;
  /** Elements whose position is compared. Default 24. */
  sampleSize?: number;
};

/** Hidden elements are not recorded but cost time, so the walk has a limit of its own. */
const VISITS_PER_NODE = 10;
const POSITION_TOLERANCE = 1;
const NOT_RENDERED = new Set(['head', 'script', 'style', 'noscript', 'template']);

type PathStep = { parent: PathStep | null; inShadow: boolean; tag: string; nth: number; index: number };

const scrollOf = (doc: Document): Point => ({
  x: doc.defaultView?.scrollX ?? 0,
  y: doc.defaultView?.scrollY ?? 0,
});

export const isNear = (a: number, b: number) => Math.abs(a - b) < POSITION_TOLERANCE;

export const isSameRect = (a: Rect, b: Rect) =>
  isNear(a.x, b.x) && isNear(a.y, b.y) && isNear(a.w, b.w) && isNear(a.h, b.h);

function visiblePart(rect: Rect, viewport: ViewportSize): Rect | null {
  const x = Math.max(0, rect.x);
  const y = Math.max(0, rect.y);
  const w = Math.min(viewport.w, rect.x + rect.w) - x;
  const h = Math.min(viewport.h, rect.y + rect.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

export function isRecordedAncestor(
  nodes: readonly SnapshotNode[],
  ancestor: number,
  index: number,
): boolean {
  // Parents come first, so the walk can stop at the ancestor's index.
  let i = index;
  while (i > ancestor) i = nodes[i]!.parentIndex;
  return i === ancestor;
}

/** Paint order cannot be derived from rectangles, so the browser is asked at each centre. */
function recordStacking(
  doc: Document,
  nodes: readonly SnapshotNode[],
  viewport: ViewportSize,
  indexes: ReadonlyMap<Element, number>,
): void {
  const below = new Map<number, Set<number>>();
  const add = (upper: number, lower: number) => {
    const known = below.get(upper);
    if (known) known.add(lower);
    else below.set(upper, new Set([lower]));
  };
  for (const index of indexes.values()) {
    const visible = visiblePart(nodes[index]!.details!.rect, viewport)!;
    const centre = { x: visible.x + visible.w / 2, y: visible.y + visible.h / 2 };
    const found = deepElementsFromPoint(doc, centre).map(outermostSvg);
    // First position only: a repeated element is listed for its background as well.
    const stack = [...new Set(found)].map((e) => indexes.get(e));
    const own = stack.indexOf(index);
    if (own < 0) continue;
    stack.forEach((other, position) => {
      if (other === undefined || other === index) return;
      if (isRecordedAncestor(nodes, other, index) || isRecordedAncestor(nodes, index, other)) return;
      if (position < own) add(other, index);
      else add(index, other);
    });
  }
  for (const [upper, lower] of below) nodes[upper]!.details!.over = [...lower];
}

/**
 * Records what is visible right now. Synchronous; call it right before taking the screenshot,
 * with your own overlay already hidden, and pass the result through `recheckSnapshot` afterwards.
 */
export function prepareDomSnapshot(
  root: Document | Element = document,
  options: PrepareSnapshotOptions = {},
): DomSnapshot {
  const { maxNodes = 2000 } = options;
  if (!(maxNodes >= 0)) throw new RangeError(`maxNodes must not be negative, got ${maxNodes}`);
  const doc = isElement(root) ? root.ownerDocument : root;
  const viewport = measureViewport(doc);
  const reader = new ElementReader();
  const nodes: SnapshotNode[] = [];
  const indexes = new Map<Element, number>();
  const shadowRoots: ShadowRoot[] = [];
  let truncated = false;
  let visits = maxNodes * VISITS_PER_NODE;

  const missingSteps = (step: PathStep): number =>
    step.index >= 0 ? 0 : 1 + (step.parent ? missingSteps(step.parent) : 0);

  const record = (step: PathStep): SnapshotNode => {
    if (step.index >= 0) return nodes[step.index]!;
    if (step.parent) record(step.parent);
    const node: SnapshotNode = {
      parentIndex: step.parent?.index ?? -1,
      ...(step.inShadow && { inShadow: true as const }),
      tag: step.tag,
      nth: step.nth,
    };
    step.index = nodes.push(node) - 1;
    return node;
  };

  const readDetails = (
    element: Element,
    rect: Rect,
    paint: PaintKind | undefined,
  ): SnapshotDetails => {
    const frame = isCrossOriginFrame(element) ? { host: frameHost(element) } : null;
    return {
      ...reader.facts(element),
      rect,
      ...(paint && { paint }),
      ...(frame && { crossOriginFrame: { ...(frame.host && { host: frame.host }) } }),
    };
  };

  const visitChildren = (parent: ParentNode, step: PathStep, inShadow: boolean) => {
    const counts = new Map<string, number>();
    for (const child of parent.children) {
      if (truncated) return;
      const nth = (counts.get(child.localName) ?? 0) + 1;
      counts.set(child.localName, nth);
      visit(child, { parent: step, inShadow, tag: child.localName, nth, index: -1 });
    }
  };

  const visit = (element: Element, step: PathStep) => {
    if (NOT_RENDERED.has(step.tag)) return;
    if (visits-- <= 0) {
      truncated = true;
      return;
    }
    const style = reader.style(element);
    if (!style.rendered || style.concealed) return;
    const rect = rectOf(element);
    const isShown = visiblePart(rect, viewport) !== null && reader.isShown(element, rect);
    const paint = isShown ? reader.paintKind(element) : undefined;
    if (isShown && (style.hittable || paint)) {
      if (nodes.length + missingSteps(step) > maxNodes) {
        truncated = true;
        return;
      }
      record(step).details = readDetails(element, rect, paint);
      indexes.set(element, step.index);
    }
    if (step.tag === 'svg') return;
    if (element.shadowRoot) {
      shadowRoots.push(element.shadowRoot);
      visitChildren(element.shadowRoot, step, true);
    }
    visitChildren(element, step, false);
  };

  const stepFor = (element: Element): PathStep => {
    const parent = composedParent(element);
    return {
      parent: parent && stepFor(parent.element),
      inShadow: parent?.inShadow ?? false,
      tag: element.localName,
      nth: nthOfType(element),
      index: -1,
    };
  };

  const start: Element | null = isElement(root) ? root : root.documentElement;
  if (start) visit(start, stepFor(start));
  withAllHittable(doc, shadowRoots, () => recordStacking(doc, nodes, viewport, indexes));
  return {
    capturedAt: Date.now(),
    viewport,
    scroll: scrollOf(doc),
    nodes,
    truncated,
    stale: false,
    ...findPrivacyRects(doc, viewport),
  };
}

/** Finds recorded nodes in the live page by their structural path. */
export function createLocator(snapshot: DomSnapshot, doc: Document) {
  const found = new Map<number, Element | null>();
  const locate = (index: number): Element | null => {
    const known = found.get(index);
    if (known !== undefined) return known;
    const node = snapshot.nodes[index];
    let element: Element | null = null;
    if (node && node.parentIndex < 0) {
      const root = doc.documentElement;
      element = root?.localName === node.tag ? root : null;
    } else if (node) {
      const parent = locate(node.parentIndex);
      const container = node.inShadow ? parent?.shadowRoot : parent;
      let nth = 0;
      for (const child of container?.children ?? []) {
        if (child.localName === node.tag && ++nth === node.nth) {
          element = child;
          break;
        }
      }
    }
    found.set(index, element);
    return element;
  };
  return locate;
}

/**
 * Call it right after the screenshot. Returns a copy that is marked `stale` when the page scrolled,
 * resized or moved meanwhile. `sensitiveRects` and `uninspectableRects` then cover the positions
 * before and after, so use those of the returned snapshot.
 */
export function recheckSnapshot(
  snapshot: DomSnapshot,
  options: RecheckSnapshotOptions = {},
): DomSnapshot {
  const { document: doc = document, sampleSize = 24 } = options;
  const viewport = measureViewport(doc);
  const scroll = scrollOf(doc);
  const locate = createLocator(snapshot, doc);
  const recorded = snapshot.nodes.flatMap(({ details }, index) =>
    details ? [{ index, rect: details.rect }] : [],
  );
  const stride = Math.max(1, recorded.length / Math.max(1, sampleSize));
  const moved = (sample: (typeof recorded)[number] | undefined) => {
    const element = sample && locate(sample.index);
    return !element || !isSameRect(rectOf(element), sample.rect);
  };
  let stale =
    snapshot.stale ||
    !isNear(viewport.w, snapshot.viewport.w) ||
    !isNear(viewport.h, snapshot.viewport.h) ||
    !isNear(scroll.x, snapshot.scroll.x) ||
    !isNear(scroll.y, snapshot.scroll.y);
  for (let i = 0; !stale && i < recorded.length; i += stride) {
    stale = moved(recorded[Math.floor(i)]);
  }

  const merge = (before: RedactionMaskRect[], after: RedactionMaskRect[]) => [
    ...new Map([...before, ...after].map((r) => [`${r.x},${r.y},${r.w},${r.h}`, r])).values(),
  ];
  const now = findPrivacyRects(doc, viewport);
  return {
    ...snapshot,
    stale,
    sensitiveRects: merge(snapshot.sensitiveRects, now.sensitiveRects),
    uninspectableRects: merge(snapshot.uninspectableRects, now.uninspectableRects),
  };
}
