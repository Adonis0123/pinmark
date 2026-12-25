import { readElementSource } from '@ua/browser';

/**
 * React and Vue keep their debug fields on DOM nodes as page-world properties, which the isolated
 * world of the page agent cannot see. The agent therefore marks the element with an attribute of
 * one-time value, and a script in the page's world reads the fields. Its result goes straight to
 * the service worker as the result of `executeScript`: the page has no channel to answer on. The
 * page can still tamper with its own world, so the result stays untrusted.
 */

const MARK = 'data-pinmark-source';
/** Longer than one lookup takes, so that no mark stays behind when the service worker dies. */
export const MARK_TTL_MS = 5000;
/** Lookups for several annotations may overlap. */
const MAX_MARKED = 20;
const MAX_REPLY = 50_000;

/** Isolated world. Returns a function that removes the mark. */
export function markForSource(element: Element, mark: string): () => void {
  element.setAttribute(MARK, mark);
  const clear = () => {
    clearTimeout(timer);
    if (element.getAttribute(MARK) === mark) element.removeAttribute(MARK);
  };
  const timer = setTimeout(clear, MARK_TTL_MS);
  return clear;
}

function* markedElements(root: Document | ShadowRoot): Generator<Element> {
  for (const element of root.querySelectorAll('*')) {
    if (element.hasAttribute(MARK)) yield element;
    if (element.shadowRoot) yield* markedElements(element.shadowRoot);
  }
}

/** Page world. Text, so that no getter of a page object runs later in the service worker. */
export function readMarkedSources(document: Document): string {
  const found: Array<[string | null, unknown]> = [];
  for (const element of markedElements(document)) {
    if (found.length === MAX_MARKED) break;
    found.push([element.getAttribute(MARK), readElementSource(element)]);
  }
  return JSON.stringify(found);
}

/** Service worker. Undefined unless exactly one element carried the mark. */
export function pickSource(result: unknown, mark: string): unknown {
  if (typeof result !== 'string' || result.length > MAX_REPLY) return undefined;
  try {
    const found: unknown = JSON.parse(result);
    if (!Array.isArray(found)) return undefined;
    const own = found.filter((entry: unknown) => Array.isArray(entry) && entry[0] === mark);
    return own.length === 1 ? (own[0] as unknown[])[1] : undefined;
  } catch {
    return undefined;
  }
}
