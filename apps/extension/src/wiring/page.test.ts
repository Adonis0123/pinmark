// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pageDom } from './page.js';

/** happy-dom has no layout. */
let left: number;

beforeEach(() => {
  left = 0;
  Object.assign(window, { innerWidth: 1000, innerHeight: 500 });
  Object.assign(document, { elementsFromPoint: () => [] });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.localName === 'x-login' ? new DOMRect(left, 0, 100, 50) : new DOMRect(0, 0, 1000, 500);
  });
});
afterEach(() => vi.restoreAllMocks());

it('reports a closed shadow root where it was before and after the screenshot', () => {
  document.body.innerHTML = '<x-login></x-login>';
  document.querySelector('x-login')!.attachShadow({ mode: 'closed' }).innerHTML =
    '<input type="password">';
  const { snapshot } = pageDom.prepare();
  left = 200;
  expect(pageDom.recheck(snapshot)).toMatchObject({
    sensitiveRects: [],
    uninspectableRects: [
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 20, y: 0, w: 10, h: 10 },
    ],
  });
});

it('reports nothing on a page that can be read', () => {
  document.body.innerHTML = '<p>text</p>';
  expect(pageDom.recheck(pageDom.prepare().snapshot)).toMatchObject({ uninspectableRects: [] });
});
