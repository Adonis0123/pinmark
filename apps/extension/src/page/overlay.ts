const HOST_CSS: Record<string, string> = {
  all: 'initial',
  position: 'fixed',
  margin: '0',
  padding: '0',
  border: '0',
  background: 'none',
  overflow: 'hidden',
  'z-index': '2147483647',
};
const FULL_SCREEN: Record<string, string> = {
  inset: '0',
  width: '100vw',
  height: '100dvh',
  'max-width': 'none',
  'max-height': 'none',
  'pointer-events': 'auto',
};

export const HOST_ATTRIBUTE = 'data-pinmark-overlay';

function deepElementAt(document: Document, x: number, y: number): Element | null {
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

function modalAround(element: Element | null): HTMLElement | undefined {
  let node: Node | null = element;
  while (node) {
    if (node.nodeName === 'DIALOG' && (node as Element).matches(':modal')) return node as HTMLElement;
    node = node.parentNode ?? (node as Partial<ShadowRoot>).host ?? null;
  }
  return undefined;
}

/**
 * The modal dialog on top, if any. Everything outside it is inert, so only what answers a hit
 * test counts; the order in the document says nothing about the order on screen.
 */
export function topmostModal(document: Document): HTMLElement | undefined {
  const { clientWidth, clientHeight } = document.documentElement;
  const centers = [...document.querySelectorAll('dialog')]
    .map((dialog) => dialog.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => [r.x + r.width / 2, r.y + r.height / 2] as const);
  // The viewport center also hits the backdrop of dialogs inside shadow roots.
  for (const [x, y] of [[clientWidth / 2, clientHeight / 2] as const, ...centers]) {
    const modal = modalAround(deepElementAt(document, x, y));
    if (modal) return modal;
  }
  return undefined;
}

/** Shows a host element above everything on the page, usable even next to an open modal. */
export function showOnTop(document: Document, options: { fullScreen: boolean }) {
  const host = document.createElement('div');
  host.setAttribute(HOST_ATTRIBUTE, '');
  const css = { ...HOST_CSS, ...(options.fullScreen && FULL_SCREEN) };
  // Without `important`, a page rule such as `div { display: none !important }` would win.
  for (const [name, value] of Object.entries(css)) host.style.setProperty(name, value, 'important');
  const root = host.attachShadow({ mode: 'closed' });
  const modal = topmostModal(document);
  (modal ?? document.documentElement).append(host);
  // The top layer escapes a dialog with `transform`, which would shift and clip the overlay.
  try {
    host.popover = 'manual';
    host.showPopover();
  } catch (error) {
    host.remove();
    throw error;
  }
  return { host, root, modal };
}

export function removeOverlays(document: Document): void {
  // Also those of an earlier extension version, whose script can no longer reach them.
  document.querySelectorAll(`[${HOST_ATTRIBUTE}]`).forEach((el) => el.remove());
}
