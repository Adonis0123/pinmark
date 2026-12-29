/** Shares the tag with `shell.ts`, so that layers of another copy of this package count too. */
export const TAG_NAME = 'pinmark-annotator';

/** Layers of this page in the order they opened. The last one lies on top. */
const layers: HTMLElement[] = [];

export function trackLayer(host: HTMLElement, signal: AbortSignal): void {
  layers.push(host);
  signal.addEventListener('abort', () => layers.splice(layers.indexOf(host), 1), { once: true });
}

const isLayer = (node: unknown): node is HTMLElement =>
  node instanceof HTMLElement && node.localName === TAG_NAME;

/** Follows open shadow roots down to the element that currently holds focus. */
export function deepActiveElement(root: Document | ShadowRoot = document): Element | null {
  let active: Element | null = root.activeElement;
  while (active?.shadowRoot?.activeElement && active.shadowRoot.activeElement !== active) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function focusedLayer(): HTMLElement | null {
  let active = document.activeElement;
  while (active && !isLayer(active)) {
    const next = active.shadowRoot?.activeElement ?? null;
    if (next === active) return null;
    active = next;
  }
  return active;
}

/**
 * True for the one layer that may react to this event: the one that has the focus, else the one on
 * top. All layers listen on `window`, and a send meant for one must never confirm another.
 */
export function isEventFor(host: HTMLElement, event: Event): boolean {
  const used = event.composedPath().find(isLayer) ?? focusedLayer();
  if (used) return used === host;
  return layers.findLast((layer) => layer.checkVisibility?.() !== false) === host;
}

/** For focus moves that no key or click asked for: they must not pull the user out of another layer. */
export function focusUnlessElsewhere(el: HTMLElement): void {
  const own = el.getRootNode();
  const focused = focusedLayer();
  if (focused && focused.shadowRoot !== own) return;
  el.focus({ preventScroll: true });
}
