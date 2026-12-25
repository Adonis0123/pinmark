import { vi } from 'vitest';

/**
 * happy-dom has no layout. Elements get their box from `data-rect="x,y,w,h"`, and later elements in
 * a tree lie on top of earlier ones unless `data-z` says otherwise.
 */
function boxOf(element: Element) {
  const [x = 0, y = 0, w = 0, h = 0] = (element.getAttribute('data-rect') ?? '')
    .split(',')
    .map(Number);
  return { x, y, w, h };
}

function hitTest(root: Document | ShadowRoot, px: number, py: number): Element[] {
  const zOf = (element: Element) =>
    Number(element.closest('[data-z]')?.getAttribute('data-z') ?? 0);
  const all = [...root.querySelectorAll('*')].map((element, order) => ({ element, order }));
  return all
    .filter(({ element }) => {
      const { x, y, w, h } = boxOf(element);
      return px >= x && px < x + w && py >= y && py < y + h;
    })
    .filter(({ element }) => getComputedStyle(element).display !== 'none')
    .filter(({ element }) => getComputedStyle(element).pointerEvents !== 'none')
    .sort((a, b) => zOf(b.element) - zOf(a.element) || b.order - a.order)
    .map(({ element }) => element);
}

export function installLayout(): void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const { x, y, w, h } = boxOf(this);
    return new DOMRect(x, y, w, h);
  });
  // The global `Document` of happy-dom is not in the prototype chain of `document`.
  for (const target of [document, ShadowRoot.prototype]) {
    Object.assign(target, {
      elementsFromPoint(this: Document | ShadowRoot, x: number, y: number) {
        const own = hitTest(this, x, y);
        // Chromium lists the elements of the outer trees as well.
        const host = 'host' in this ? this.host : null;
        const outer = host?.getRootNode() as Document | ShadowRoot | undefined;
        return outer ? [...own, ...outer.elementsFromPoint(x, y)] : own;
      },
      elementFromPoint(this: Document | ShadowRoot, x: number, y: number) {
        return hitTest(this, x, y)[0] ?? null;
      },
    });
  }
}

export function setWindow(values: Record<string, number>): void {
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(window, name, { value, configurable: true, writable: true });
  }
}

/** The viewport is 1000 x 500, so 1 % is 10 px across and 5 px down. */
export function render(html: string): void {
  setWindow({ innerWidth: 1000, innerHeight: 500, scrollX: 0, scrollY: 0 });
  document.documentElement.setAttribute('data-rect', '0,0,1000,500');
  document.body.setAttribute('data-rect', '0,0,1000,500');
  document.body.innerHTML = html;
}

export function attachShadow(host: Element, html: string): ShadowRoot {
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = html;
  return root;
}

export const $ = (selector: string, root: ParentNode = document): HTMLElement => {
  const element = root.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`No element for ${selector}`);
  return element;
};
