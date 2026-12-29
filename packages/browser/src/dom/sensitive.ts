import type { Rect, RedactionMaskRect } from '@ua/core';
import { isPrivateElement } from './privacy-predicates.js';
import { ElementReader } from './reader.js';
import { hidesContent, isElement, rectOf, renderedChildren, unionRects } from './tree.js';
import type { ViewportSize } from './viewport.js';

export const isFrame = (element: Element): element is HTMLIFrameElement =>
  element.localName === 'iframe' || element.localName === 'frame';

function frameDocument(frame: HTMLIFrameElement): Document | null {
  try {
    return frame.contentDocument;
  } catch {
    return null;
  }
}

/** Cross-origin, or sandboxed into an origin of its own. */
export const isCrossOriginFrame = (element: Element): element is HTMLIFrameElement =>
  isFrame(element) && frameDocument(element) === null;

export function frameHost(frame: HTMLIFrameElement): string | undefined {
  try {
    return new URL(frame.getAttribute('src') ?? '', frame.baseURI).host || undefined;
  } catch {
    return undefined;
  }
}

/** Covers the whole tree: a node budget here would silently leave secrets on the screenshot. */
function* sensitiveElements(root: Document | ShadowRoot): Generator<Element> {
  for (const element of root.querySelectorAll('*')) {
    if (element.shadowRoot) yield* sensitiveElements(element.shadowRoot);
    if (isPrivateElement(element)) yield element;
    else if (isFrame(element)) {
      const inner = frameDocument(element);
      // Same-origin frames are covered as a whole, which needs no mapping of inner coordinates.
      if (!inner || !sensitiveElements(inner).next().done) yield element;
    }
  }
}

/** Elements that show content of a closed shadow root, and same-origin frames that hold one. */
function* uninspectableElements(root: Document | ShadowRoot): Generator<Element> {
  for (const element of root.querySelectorAll('*')) {
    if (element.shadowRoot) yield* uninspectableElements(element.shadowRoot);
    else if (isFrame(element)) {
      const inner = frameDocument(element);
      if (inner && !uninspectableElements(inner).next().done) yield element;
    } else if (element.localName.includes('-')) {
      const { w, h } = rectOf(element);
      if (w > 0 && h > 0 && hidesContent(element)) yield element;
    }
  }
}

/** The element's box plus content that sticks out of it, e.g. an open dropdown. */
function visualRects(element: Element, reader: ElementReader): Rect[] {
  const style = reader.style(element);
  if (!style.rendered) return [];
  const own = rectOf(element);
  // Not `isShown`: a mistake in judging clip paths and filters must not uncover a secret.
  const rects = reader.hasVisibleBox(element, own) ? [own] : [];
  if (style.clips) return rects;
  for (const child of renderedChildren(element)) {
    if (isElement(child)) rects.push(...visualRects(child, reader));
    else if (style.contents && style.visible && child.nodeType === 3) {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(child);
      rects.push(rectOf(range));
    }
  }
  return rects;
}

function toViewportPct(rect: Rect, viewport: ViewportSize): RedactionMaskRect | null {
  const axis = (start: number, size: number, total: number) => {
    const from = Math.min(100, Math.max(0, (start / total) * 100));
    const to = Math.min(100, Math.max(0, ((start + size) / total) * 100));
    return { from, size: Math.min(to - from, 100 - from) };
  };
  const x = axis(rect.x, rect.w, viewport.w);
  const y = axis(rect.y, rect.h, viewport.h);
  if (!(x.size > 0 && y.size > 0)) return null;
  return { x: x.from, y: y.from, w: x.size, h: y.size };
}

export type PrivacyRects = {
  sensitiveRects: RedactionMaskRect[];
  uninspectableRects: RedactionMaskRect[];
};

/**
 * In percent of the viewport. `sensitiveRects`: areas to black out before a screenshot leaves the
 * device. `uninspectableRects`: areas that nobody could search for such content.
 */
export function findPrivacyRects(doc: Document, viewport: ViewportSize): PrivacyRects {
  const reader = new ElementReader();
  const areasOf = (elements: Iterable<Element>) =>
    [...elements].flatMap((element) => {
      const rect = unionRects(visualRects(element, reader));
      return (rect && toViewportPct(rect, viewport)) ?? [];
    });
  return {
    sensitiveRects: areasOf(sensitiveElements(doc)),
    uninspectableRects: areasOf(uninspectableElements(doc)),
  };
}
