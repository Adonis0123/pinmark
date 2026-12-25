import type { Point, Rect } from '@ua/core';

export function rectOf(target: Element | Range): Rect {
  const { x, y, width, height } = target.getBoundingClientRect();
  return { x, y, w: width, h: height };
}

export function rectContains(rect: Rect, point: Point, slack = 0): boolean {
  return (
    point.x >= rect.x - slack &&
    point.x < rect.x + rect.w + slack &&
    point.y >= rect.y - slack &&
    point.y < rect.y + rect.h + slack
  );
}

export function unionRects(rects: readonly Rect[]): Rect | null {
  const [first, ...rest] = rects.filter((r) => r.w > 0 && r.h > 0);
  if (!first) return null;
  return rest.reduce((a, b) => {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return {
      x,
      y,
      w: Math.max(a.x + a.w, b.x + b.w) - x,
      h: Math.max(a.y + a.h, b.y + b.h) - y,
    };
  }, first);
}

export const isElement = (node: Node | null): node is Element => node?.nodeType === 1;

/** Host when `node` is an open or closed shadow root. */
const hostOf = (node: Node | null): Element | null =>
  node?.nodeType === 11 && 'host' in node ? (node as ShadowRoot).host : null;

export type Parent = { element: Element; inShadow: boolean };

/** Parent element, crossing from a shadow root to its host. */
export function composedParent(element: Element): Parent | null {
  const parent = element.parentNode;
  if (isElement(parent)) return { element: parent, inShadow: false };
  const host = hostOf(parent);
  return host && { element: host, inShadow: true };
}

/** Parent as rendered: a slotted element sits in its slot, not directly in the host. */
export function flatParent(element: Element): Element | null {
  return element.assignedSlot ?? composedParent(element)?.element ?? null;
}

/** Crosses shadow roots. An element does not contain itself. */
export function containsDeep(ancestor: Element, element: Element): boolean {
  for (let e = composedParent(element)?.element; e; e = composedParent(e)?.element) {
    if (e === ancestor) return true;
  }
  return false;
}

/**
 * True when a custom element shows something that its own children do not explain: it has none, or
 * one of them is not laid out because no slot takes it. Both point to a closed shadow root. A
 * missing `shadowRoot` alone says nothing, as most custom elements work without one.
 */
export function hidesContent(element: Element): boolean {
  if (!element.localName.includes('-') || element.shadowRoot) return false;
  if (getComputedStyle(element).getPropertyValue('content-visibility') === 'hidden') return false;
  const hasText = [...element.childNodes].some((n) => n.nodeType === 3 && n.nodeValue?.trim());
  if (!hasText && element.children.length === 0) return true;
  return [...element.children].some((child) => {
    const { display } = getComputedStyle(child);
    return display !== 'none' && display !== 'contents' && child.getClientRects().length === 0;
  });
}

/** Children as rendered: shadow content instead of light children, slotted nodes in slots. */
export function renderedChildren(element: Element): Iterable<Node> {
  if (element.shadowRoot) return element.shadowRoot.childNodes;
  if (element.localName === 'slot') {
    const assigned = (element as HTMLSlotElement).assignedNodes();
    if (assigned.length > 0) return assigned;
  }
  return element.childNodes;
}

export function nthOfType(element: Element): number {
  let nth = 1;
  for (let e = element.previousElementSibling; e; e = e.previousElementSibling) {
    if (e.localName === element.localName) nth++;
  }
  return nth;
}

/** Icons are described as a whole; their inner shapes mean nothing to the reader. */
export function outermostSvg(element: Element): Element {
  let result = element;
  for (let e: Element | null = element; e; e = e.parentElement) {
    if (e.localName === 'svg') result = e;
  }
  return result;
}

/** Top first. Enters open shadow roots; content of closed ones is represented by the host. */
export function deepElementsFromPoint(root: Document | ShadowRoot, { x, y }: Point): Element[] {
  const result: Element[] = [];
  for (const element of root.elementsFromPoint(x, y)) {
    // Shadow roots also report elements of the outer trees.
    if (element.getRootNode() !== root) continue;
    if (element.shadowRoot) result.push(...deepElementsFromPoint(element.shadowRoot, { x, y }));
    result.push(element);
  }
  return result;
}
