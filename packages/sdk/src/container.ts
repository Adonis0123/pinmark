/** Libraries such as Radix pull the focus back into elements with these roles. */
const TRAP = 'dialog[open], [aria-modal="true"], [role="dialog"], [role="alertdialog"]';

/** `closest` that continues through shadow roots. */
function closestAcross(from: Element | null, selector: string): HTMLElement | null {
  for (let el = from; el; ) {
    const hit = el.closest<HTMLElement>(selector);
    if (hit) return hit;
    const root = el.getRootNode();
    el = root instanceof ShadowRoot ? root.host : null;
  }
  return null;
}

function deepElementFromPoint(x: number, y: number): Element | null {
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

/**
 * Everything outside the topmost modal dialog is inert, so the layer has to live inside it. A hit
 * test finds that dialog, because its backdrop covers the viewport; the last `:modal` in the
 * document is not necessarily the topmost one.
 */
export function findContainer(target?: Element): HTMLElement {
  const top = deepElementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
  const modal = closestAcross(top, ':modal');
  const trap = closestAcross(target ?? null, TRAP);
  if (modal) return trap && modal.contains(trap) ? trap : modal;
  return trap ?? document.body;
}
