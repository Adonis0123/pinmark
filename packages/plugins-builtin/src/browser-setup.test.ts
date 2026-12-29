// @vitest-environment happy-dom
import type { AnnotationShape } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeClipboard, hostWith, mediaSession, never } from '../test/helpers.js';
import { collectEnvContext, createBrowserSetup, createDomHitPort, createPlugins } from './index.js';

const pin = (x: number, y: number): AnnotationShape => ({ kind: 'pin', pointPct: { x, y } });

/** Element, box and stacking order, topmost first. happy-dom has no layout of its own. */
let layout: Array<[Element, DOMRect]>;
let image: HTMLImageElement;
let overlay: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = '<img id="room"><button id="beside">Buy</button><pinmark-annotator></pinmark-annotator>';
  image = document.querySelector('img')!;
  overlay = document.querySelector('pinmark-annotator')!;
  Object.defineProperties(image, {
    naturalWidth: { value: 200, configurable: true },
    naturalHeight: { value: 100, configurable: true },
  });
  const full = new DOMRect(0, 0, window.innerWidth, window.innerHeight);
  layout = [
    [overlay, full],
    [document.querySelector('button')!, new DOMRect(300, 0, 100, 100)],
    [image, new DOMRect(100, 100, 200, 200)],
    [document.body, full],
    [document.documentElement, full],
  ];
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return layout.find(([el]) => el === this)?.[1] ?? new DOMRect();
  });
  Object.assign(document, {
    elementsFromPoint: (x: number, y: number) =>
      layout
        .filter(([el, r]) => x >= r.left && x < r.right && y >= r.top && y < r.bottom && !clipped(el))
        .map(([el]) => el),
  });
});
const clipped = (el: Element) => el === overlay && overlay.style.getPropertyValue('clip-path') !== '';
afterEach(() => vi.restoreAllMocks());

describe('createDomHitPort', () => {
  const resolve = (port: ReturnType<typeof createDomHitPort>, shape: AnnotationShape, snapshot: unknown) =>
    port.resolveAt(shape, { snapshot, includeSource: false, signal: never });

  it('reads percentages against the picture and looks below the annotation layer', async () => {
    image.style.objectFit = 'contain';
    const port = createDomHitPort();
    // 200 x 100 contained in 200 x 200: the picture covers y 150 to 250.
    const seen: Array<[number, number]> = [];
    const original = document.elementsFromPoint.bind(document);
    const prepared = port.prepare(image);
    Object.assign(document, {
      elementsFromPoint: (x: number, y: number) => (seen.push([x, y]), original(x, y)),
    });
    expect(await resolve(port, pin(50, 10), prepared)).toMatchObject({
      status: 'matched',
      matches: [{ tagName: 'img', confidence: 'high' }],
    });
    expect(seen).toContainEqual([200, 160]);
    expect(overlay.style.getPropertyValue('clip-path')).toBe('');
  });

  it('never names another element after the page scrolled', async () => {
    const port = createDomHitPort();
    const prepared = port.prepare(image);
    layout = layout.map(([el, r]) =>
      el === image || el.id === 'beside' ? [el, new DOMRect(r.x, r.y - 90, r.width, r.height)] : [el, r],
    );
    expect(await resolve(port, pin(50, 50), prepared)).toMatchObject({
      matches: [{ tagName: 'img', confidence: 'stale' }],
    });
  });

  it('accepts the wrapped target of media-element and gives up without a position', async () => {
    const port = createDomHitPort();
    expect(await resolve(port, pin(50, 50), port.prepare({ element: image }))).toMatchObject({
      matches: [{ tagName: 'img' }],
    });
    for (const target of [undefined, 'x', { element: null }, document.createElement('img')]) {
      expect(await resolve(port, pin(50, 50), port.prepare(target))).toMatchObject({
        status: 'unavailable',
      });
    }
  });

  it('resolves both arrow endpoints and forwards allowProdReact for production React fibers', async () => {
    function HeroCard() {
      return null;
    }
    Object.defineProperty(image, '__reactFiber$prod', {
      value: { type: HeroCard, memoizedProps: { variant: 'elevated' }, return: null },
      enumerable: true,
      configurable: true,
    });
    const port = createDomHitPort();
    const prepared = port.prepare(image);

    const withoutProd = await port.resolveAt(pin(50, 50), {
      snapshot: prepared,
      includeSource: true,
      signal: never,
    });
    expect(withoutProd.status === 'matched' ? withoutProd.matches[0]?.source : null).toBeUndefined();

    const withProd = await port.resolveArrowEnds!(
      { kind: 'arrow', fromPct: { x: 25, y: 50 }, toPct: { x: 75, y: 50 } },
      { snapshot: prepared, includeSource: true, allowProdReact: true, signal: never },
    );
    expect(withProd.dom).toMatchObject({
      status: 'matched',
      matches: [
        {
          tagName: 'img',
          source: {
            framework: 'react',
            componentStack: ['HeroCard'],
            propKeys: ['variant'],
            safeProps: { variant: 'elevated' },
          },
        },
      ],
    });
    expect(withProd.toDom).toMatchObject({
      status: 'matched',
      matches: [{ tagName: 'img' }],
    });
  });
});

describe('createBrowserSetup', () => {
  it('connects default plugins without opening indexedDB, and switches history/env by settings', () => {
    const open = vi.fn();
    vi.stubGlobal('indexedDB', { open });
    const defaults = createBrowserSetup();
    expect(defaults.plugins.map(({ id }) => id)).toEqual(createPlugins('sdk').plugins.map(({ id }) => id));
    expect(defaults.skipped).toEqual([]);
    expect(defaults.environment()).toMatchObject({ viewport: { w: window.innerWidth } });
    expect(open).not.toHaveBeenCalled();

    const custom = createBrowserSetup({
      settings: { 'indexeddb-history': { enabled: true }, 'env-context': { enabled: false } },
    });
    expect(custom.plugins.find(({ kind }) => kind === 'storage')?.id).toBe('indexeddb-history');
    expect(custom.environment()).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('downloads a linked image once for all of its uses', async () => {
    const fetchImage = vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')));
    const { plugins, compositor } = createBrowserSetup({
      ports: { fetchImage, clipboard: fakeClipboard() },
    });
    const host = await hostWith(plugins, compositor);
    const session = mediaSession({ kind: 'url', url: 'https://cdn.example/a.png', reason: 'cors' });
    await host.prepareOutput('image-edit-prompt', session);
    await expect(host.prepareOutput('screenshot-export', session)).rejects.toThrow();
    expect(fetchImage).toHaveBeenCalledTimes(1);
  });

  it('collectEnvContext reads the real window without patching window, navigator, or console', () => {
    const shape = (target: object) => Object.getOwnPropertyDescriptors(target);
    const targets = [window, navigator, Object.getPrototypeOf(navigator) as object, console];
    const before = targets.map(shape);
    const env = collectEnvContext();
    expect(env?.viewport).toEqual({ w: window.innerWidth, h: window.innerHeight });
    targets.forEach((target, i) => expect(shape(target)).toEqual(before[i]));
  });
});
