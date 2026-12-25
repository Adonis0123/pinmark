// @vitest-environment happy-dom
import { assertEnrichment } from '@ua/core';
import type { AnnotationShape, DomEnrichment, DomMatch } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { $, attachShadow, installLayout, render, setWindow } from '../../test/dom-fixture.js';
import { resolveDomAt } from './resolve.js';
import { prepareDomSnapshot, recheckSnapshot } from './snapshot.js';

/** Viewport pixels to a pin. */
const pin = (x: number, y: number): AnnotationShape => ({
  kind: 'pin',
  pointPct: { x: x / 10, y: y / 5 },
});
const box = (x: number, y: number, w: number, h: number): AnnotationShape => ({
  kind: 'box',
  bboxPct: { x: x / 10, y: y / 5, w: w / 10, h: h / 5 },
});

function matchOf(result: DomEnrichment): DomMatch {
  assertEnrichment({ dom: result });
  expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  if (result.status !== 'matched') throw new Error(`expected a match, got ${result.status}`);
  expect(result.matches).toHaveLength(1);
  return result.matches[0]!;
}

const PAGE = `
  <main data-rect="0,0,1000,400">
    <button data-testid="save" role="button" aria-label="Save file" data-rect="100,100,100,50"
      style="color: red; cursor: pointer">Save <b data-rect="150,100,20,20">now</b></button>
    <p data-rect="0,200,400,50">First paragraph</p>
  </main>`;

const MENU = `
  <main data-rect="0,0,1000,400"><p data-rect="0,100,400,100">Text below the menu</p></main>
  <div id="menu" data-rect="0,100,200,60">
    <a data-rect="0,100,200,30">Rename</a><a data-rect="0,130,200,30">Delete</a>
  </div>`;

beforeEach(() => {
  installLayout();
  render(PAGE);
});
afterEach(() => vi.restoreAllMocks());

describe('unchanged page', () => {
  it('describes the live element with high confidence', async () => {
    const match = matchOf(await resolveDomAt(pin(110, 140), prepareDomSnapshot()));
    expect(match).toMatchObject({
      tagName: 'button',
      confidence: 'high',
      testId: 'save',
      role: 'button',
      ariaLabel: 'Save file',
      textSnippet: 'Save now',
    });
    expect(document.querySelector(match.cssSelector)).toBe($('button'));
    expect(match.computedStyles).toMatchObject({ color: 'red' });
    expect(match.computedStyles).not.toHaveProperty('cursor');
    expect(match).not.toHaveProperty('source');
  });

  it('works on a snapshot that went through JSON', async () => {
    const snapshot = JSON.parse(JSON.stringify(prepareDomSnapshot()));
    expect(matchOf(await resolveDomAt(pin(10, 210), snapshot)).confidence).toBe('high');
  });

  it('maps percent to `surfaceRect` for media', async () => {
    const surfaceRect = { x: 0, y: 200, w: 400, h: 50 };
    const shape: AnnotationShape = { kind: 'pin', pointPct: { x: 50, y: 50 } };
    const result = await resolveDomAt(shape, prepareDomSnapshot(), { surfaceRect });
    expect(matchOf(result).tagName).toBe('p');
  });

  it('hides the overlay during hit testing only', async () => {
    const snapshot = prepareDomSnapshot();
    document.body.insertAdjacentHTML('beforeend', '<x-overlay data-rect="0,0,1000,500"></x-overlay>');
    const overlay = $('x-overlay');
    const withOverlayHidden = vi.fn(async <T>(fn: () => T) => {
      overlay.style.pointerEvents = 'none';
      try {
        return fn();
      } finally {
        overlay.style.pointerEvents = '';
      }
    });
    const match = matchOf(await resolveDomAt(pin(110, 140), snapshot, { withOverlayHidden }));
    expect(match).toMatchObject({ tagName: 'button', confidence: 'high' });
    expect(withOverlayHidden).toHaveBeenCalledOnce();
    expect(overlay.style.pointerEvents).toBe('');
  });

  it('accepts that the browser rounds the point to whole pixels', async () => {
    render('<p data-rect="0,0,500,120">Above</p><a data-rect="0,120,500,50">Hit</a>');
    const hit = document.elementsFromPoint.bind(document);
    vi.spyOn(document, 'elementsFromPoint').mockImplementation((x, y) =>
      hit(Math.round(x), Math.round(y)),
    );
    const match = matchOf(await resolveDomAt(pin(10, 119.67), prepareDomSnapshot()));
    expect(match).toMatchObject({ tagName: 'a', confidence: 'high' });
  });

  it('describes an icon as one svg', async () => {
    render('<svg data-rect="0,0,20,20"><g><path data-rect="0,0,20,20"></path></g></svg>');
    const match = matchOf(await resolveDomAt(pin(5, 5), prepareDomSnapshot()));
    expect(match).toMatchObject({ tagName: 'svg', confidence: 'high' });
  });
});

describe('layers that are seen but not clicked', () => {
  const UNDER = '<button data-rect="0,0,200,50">UNDER</button>';
  const AT = 'data-rect="0,0,200,50"';
  /** On every element, as happy-dom does not inherit it. */
  const THROUGH = 'style="pointer-events:none"';

  beforeEach(() => {
    // Text fills the box of its element.
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      const rects = [this.getBoundingClientRect()];
      return Object.assign(rects, { item: (i: number) => rects[i] ?? null });
    });
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      return this.startContainer.parentElement?.getBoundingClientRect() ?? new DOMRect();
    });
    const find = document.elementsFromPoint.bind(document);
    vi.spyOn(document, 'elementsFromPoint').mockImplementation((x, y) =>
      find(x, y).filter((element) => !element.closest('[inert], [data-clipped]')),
    );
  });

  const candidates = async (html: string, shape = pin(50, 25)) => {
    render(html);
    const result = await resolveDomAt(shape, prepareDomSnapshot());
    assertEnrichment({ dom: result });
    if (result.status !== 'matched') return result.status;
    return result.matches.map((m) => `${m.confidence} ${m.tagName} ${m.textSnippet ?? ''}`.trim());
  };

  it('names the overlay first and gives up `high`', async () => {
    const html = `${UNDER}<div ${AT} style="pointer-events:none">OVERLAY</div>`;
    expect(await candidates(html)).toEqual(['low div OVERLAY', 'low button UNDER']);
    expect(document.adoptedStyleSheets).toEqual([]);
  });

  it.each([
    ['a coloured box', `<i ${AT} style="pointer-events:none;background-color:red"></i>`, 'low i'],
    ['an svg shape', `<svg ${THROUGH} ${AT}><rect ${THROUGH} ${AT}></rect></svg>`, 'low svg'],
    ['a picture', `<img ${AT} style="pointer-events:none">`, 'low img'],
  ])('does so for %s', async (_name, overlay, expected) => {
    expect(await candidates(UNDER + overlay)).toEqual([expected, 'low button UNDER']);
  });

  it.each([
    ['inert', `<div inert ${AT}>OVERLAY</div>`],
    ['part of an inert tree', `<section inert><div ${AT}>OVERLAY</div></section>`],
    ['out of reach', `<div ${AT} style="pointer-events:none !important">OVERLAY</div>`],
  ])('cannot order an overlay that is %s, so nothing is certain', async (_name, overlay) => {
    const answer = await candidates(UNDER + overlay);
    expect(answer).toHaveLength(2);
    expect(answer).toEqual(expect.arrayContaining(['low div OVERLAY', 'low button UNDER']));
  });

  it('does not mistake cut-off inert content for an overlay', async () => {
    const collapsed = `<div inert style="overflow-x:hidden" data-rect="0,0,200,0"><p ${AT}>x</p></div>`;
    expect(await candidates(UNDER + collapsed)).toEqual(['high button UNDER']);
  });

  it('finds an overlay inside an open shadow root', async () => {
    render(`${UNDER}<x-over data-rect="0,0,200,50"></x-over>`);
    attachShadow($('x-over'), `<b ${AT} style="pointer-events:none">OVERLAY</b>`);
    const result = await resolveDomAt(pin(50, 25), prepareDomSnapshot());
    expect(result).toMatchObject({ matches: [{ tagName: 'b', confidence: 'low' }, {}] });
  });

  it('does not vouch for a host with a closed shadow root', async () => {
    const answer = await candidates(`${UNDER}<x-over ${AT}></x-over>`);
    expect(answer).toEqual(['low x-over', 'low button UNDER']);
  });

  it('does not vouch for an element that is on top through a pseudo-element only', async () => {
    const compute = getComputedStyle;
    vi.stubGlobal('getComputedStyle', (element: Element, pseudo?: string) => {
      if (pseudo !== '::after' || element.localName !== 'div') return compute(element, pseudo);
      const style = document.createElement('i').style;
      style.setProperty('content', '"OVERLAY"');
      return style;
    });
    try {
      const answer = await candidates(`${UNDER}<div ${AT}></div>`);
      expect(answer).toEqual(['low div', 'low button UNDER']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['a transparent layer that lets clicks through', `${UNDER}<div ${AT} style="pointer-events:none"></div>`, 'high button UNDER'],
    ['an overlay that lies below', `<div ${AT} style="pointer-events:none">OVERLAY</div>${UNDER}`, 'high button UNDER'],
    ['the icon of a button', `<button ${AT}><svg ${THROUGH} ${AT}><rect ${THROUGH} ${AT}></rect></svg></button>`, 'high button'],
    ['a clickable child of an overlay', `${UNDER}<div style="pointer-events:none"><b ${AT}>OVERLAY</b></div>`, 'high b OVERLAY'],
    ['a disabled button', `${UNDER}<button disabled ${AT}>OFF</button>`, 'high button OFF'],
  ])('keeps `high` for %s', async (_name, html, expected) => {
    expect(await candidates(html)).toEqual([expected]);
  });

  it('prefers what is seen to an invisible layer that catches the click', async () => {
    const answer = await candidates(`${UNDER}<div ${AT}></div>`);
    expect(answer).toEqual(['low button UNDER', 'low div']);
  });

  it('is not certain about a box when an overlay covers one of its points', async () => {
    const cover = '<div data-rect="0,0,60,50" style="pointer-events:none">OVERLAY</div>';
    const answer = await candidates(UNDER + cover, box(0, 0, 200, 50));
    expect(answer).toEqual(['low button UNDER', 'low div OVERLAY']);
  });

  it('notices that a passing overlay is gone', async () => {
    render(`${UNDER}<div ${AT} style="pointer-events:none">TOAST</div>`);
    const snapshot = prepareDomSnapshot();
    $('div').remove();
    const match = matchOf(await resolveDomAt(pin(50, 25), snapshot));
    expect(match).toMatchObject({ tagName: 'div', confidence: 'low', textSnippet: 'TOAST' });
  });

  it('does not miss an empty container that is gone', async () => {
    render(`${UNDER}<div ${AT}></div>`);
    const snapshot = prepareDomSnapshot();
    $('div').remove();
    expect(matchOf(await resolveDomAt(pin(50, 25), snapshot)).confidence).toBe('high');
  });

  it('remembers an overlay that is turning transparent', async () => {
    render(`${UNDER}<div ${AT} style="pointer-events:none;background-color:red"></div>`);
    const snapshot = prepareDomSnapshot();
    $('div').style.backgroundColor = 'transparent';
    const result = await resolveDomAt(pin(50, 25), snapshot);
    expect(result).toMatchObject({ matches: [{ tagName: 'div', confidence: 'low' }, {}] });
  });

  it('ignores its own overlay that was already there for the screenshot', async () => {
    render(`${UNDER}<x-overlay ${AT} style="background-color:red"><b ${AT}>Loading</b></x-overlay>`);
    const snapshot = prepareDomSnapshot();
    const withOverlayHidden = <T>(run: () => T) => {
      const overlay = $('x-overlay');
      overlay.style.setProperty('clip-path', 'inset(100%)');
      overlay.setAttribute('data-clipped', '');
      try {
        return run();
      } finally {
        overlay.style.removeProperty('clip-path');
        overlay.removeAttribute('data-clipped');
      }
    };
    const match = matchOf(await resolveDomAt(pin(50, 25), snapshot, { withOverlayHidden }));
    expect(match).toMatchObject({ tagName: 'button', confidence: 'high' });
  });

  it('adds the source to the first candidate only', async () => {
    render(`${UNDER}<div ${AT} style="pointer-events:none">OVERLAY</div>`);
    const locateSource = vi.fn(() => ({ framework: 'react', componentStack: ['Toast'] }));
    const result = await resolveDomAt(pin(50, 25), prepareDomSnapshot(), { locateSource });
    expect(locateSource).toHaveBeenCalledExactlyOnceWith($('div'));
    if (result.status !== 'matched') throw new Error(result.status);
    expect(result.matches.map((m) => m.source !== undefined)).toEqual([true, false]);
  });
});

describe('shadow DOM', () => {
  it('enters two nested open shadow roots', async () => {
    render('<x-outer data-rect="0,0,300,300"></x-outer>');
    const outer = attachShadow($('x-outer'), '<x-inner data-rect="0,0,200,200"></x-inner>');
    const inner = attachShadow(
      $('x-inner', outer),
      '<i></i><button data-rect="0,0,100,100">Deep</button>',
    );
    const snapshot = prepareDomSnapshot();
    const match = matchOf(await resolveDomAt(pin(50, 50), snapshot));
    expect(match).toMatchObject({ tagName: 'button', confidence: 'high', textSnippet: 'Deep' });
    const steps = match.cssSelector.split(' >>> ');
    expect(steps).toHaveLength(3);
    expect(document.querySelector(steps[0]!)).toBe($('x-outer'));
    expect(inner.querySelector(steps[2]!)).toBe($('button', inner));

    $('button', inner).remove();
    expect(matchOf(await resolveDomAt(pin(50, 50), snapshot))).toMatchObject({
      tagName: 'button',
      confidence: 'low',
      cssSelector: expect.stringMatching(/x-outer.* >>> x-inner.* >>> button:nth-of-type\(1\)$/),
    });
  });
});

describe('changed page', () => {
  it.each([
    ['removed', () => $('#menu').remove()],
    ['hidden', () => ($('#menu').style.display = 'none')],
  ])('names the menu item, not what is under it, after the menu was %s', async (_name, close) => {
    render(MENU);
    const snapshot = prepareDomSnapshot();
    close();
    const match = matchOf(await resolveDomAt(pin(50, 140), snapshot));
    expect(match).toMatchObject({ tagName: 'a', confidence: 'low', textSnippet: 'Delete' });
    expect(match.cssSelector).toBe('#menu > a:nth-of-type(2)');
    expect(match).not.toHaveProperty('computedStyles');
  });

  it('reports detached when removed items cannot be told apart', async () => {
    render(MENU.replace('Rename', 'Delete'));
    const snapshot = prepareDomSnapshot();
    $('#menu').remove();
    expect(await resolveDomAt(pin(50, 140), snapshot)).toEqual({
      status: 'detached',
      fallbackSelector: '#menu > a:nth-of-type(2)',
      fallbackTag: 'a',
    });
  });

  it('is not fooled by something hidden that disappears behind an opaque layer', async () => {
    render(MENU);
    document.body.insertAdjacentHTML('beforeend', '<dialog open data-rect="0,0,1000,500">Top</dialog>');
    const snapshot = prepareDomSnapshot();
    $('#menu').remove();
    const match = matchOf(await resolveDomAt(pin(50, 140), snapshot));
    expect(match).toMatchObject({ tagName: 'dialog', confidence: 'high' });
  });

  it.each([
    ['removed', () => $('main p').remove()],
    ['moved', () => $('main p').setAttribute('data-rect', '0,300,400,100')],
  ])('keeps the menu item when partly covered text below it was %s', async (_name, change) => {
    render(MENU);
    const snapshot = prepareDomSnapshot();
    change();
    expect(matchOf(await resolveDomAt(pin(50, 140), snapshot))).toMatchObject({
      tagName: 'a',
      confidence: 'high',
      textSnippet: 'Delete',
    });
  });

  it('notices a removed layer whose centre was covered by a third element', async () => {
    render(`<p data-rect="0,0,400,100">Bottom</p><div data-rect="0,0,400,100">Layer</div>
      <i data-rect="150,0,100,100">Badge</i>`);
    const snapshot = prepareDomSnapshot();
    $('div').remove();
    expect(matchOf(await resolveDomAt(pin(10, 10), snapshot))).toMatchObject({
      tagName: 'div',
      confidence: 'low',
      textSnippet: 'Layer',
    });
  });

  it('ignores new text in an element that still lies below', async () => {
    render('<p data-rect="0,0,100,100">One</p><div data-rect="80,80,100,100">Two</div>');
    const snapshot = prepareDomSnapshot();
    $('p').textContent = 'Changed';
    expect(matchOf(await resolveDomAt(pin(90, 90), snapshot))).toMatchObject({
      tagName: 'div',
      confidence: 'high',
    });
  });

  it('gives up when nothing tells which of two elements was on top', async () => {
    // They overlap in a corner only, so neither centre shows both.
    render('<p data-rect="0,0,100,100">One</p><div data-rect="80,80,100,100">Two</div>');
    const snapshot = prepareDomSnapshot();
    $('div').remove();
    expect(await resolveDomAt(pin(90, 90), snapshot)).toMatchObject({ status: 'unavailable' });
  });

  it('is stale, with the old text, when the same node shows other content', async () => {
    const snapshot = prepareDomSnapshot();
    $('p').textContent = 'Recycled row';
    expect(matchOf(await resolveDomAt(pin(10, 210), snapshot))).toMatchObject({
      tagName: 'p',
      confidence: 'stale',
      textSnippet: 'First paragraph',
    });
  });

  it('is stale when the row around an unchanged button was recycled', async () => {
    render(`<ul data-rect="0,0,500,100"><li data-rect="0,0,500,50">
      <span data-rect="0,0,100,50">Alice</span><button data-rect="400,0,50,50">Delete</button>
    </li></ul>`);
    const snapshot = prepareDomSnapshot();
    expect(matchOf(await resolveDomAt(pin(410, 10), snapshot)).confidence).toBe('high');
    $('span').textContent = 'Bob';
    expect(matchOf(await resolveDomAt(pin(410, 10), snapshot)).confidence).toBe('stale');
  });

  it('is stale when the element moved away', async () => {
    const snapshot = prepareDomSnapshot();
    $('p').setAttribute('data-rect', '0,300,400,50');
    expect(matchOf(await resolveDomAt(pin(10, 210), snapshot))).toMatchObject({
      confidence: 'stale',
      textSnippet: 'First paragraph',
    });
  });

  it('looks below an element that appeared later', async () => {
    const snapshot = prepareDomSnapshot();
    document.body.insertAdjacentHTML('beforeend', '<aside data-rect="0,0,1000,500">Toast</aside>');
    expect(matchOf(await resolveDomAt(pin(10, 210), snapshot))).toMatchObject({
      tagName: 'p',
      confidence: 'low',
    });
  });

  it('downgrades everything when the snapshot was found stale', async () => {
    const snapshot = prepareDomSnapshot();
    setWindow({ scrollY: 40 });
    const checked = recheckSnapshot(snapshot);
    expect(matchOf(await resolveDomAt(pin(110, 140), checked)).confidence).toBe('stale');
  });
});

describe('limited knowledge', () => {
  it('gives low confidence when the budget left the element out', async () => {
    const snapshot = prepareDomSnapshot(document, { maxNodes: 3 });
    expect(snapshot.truncated).toBe(true);
    expect(matchOf(await resolveDomAt(pin(110, 140), snapshot))).toMatchObject({
      tagName: 'button',
      confidence: 'low',
    });
  });

  it('is unavailable for an empty snapshot', async () => {
    document.body.innerHTML = '';
    const snapshot = { ...prepareDomSnapshot(), nodes: [] };
    expect(await resolveDomAt(pin(1, 1), snapshot)).toMatchObject({ status: 'unavailable' });
  });
});

describe('cross-origin frames', () => {
  it('returns the host only', async () => {
    render('<iframe src="https://pay.test:8443/checkout?token=1" data-rect="0,0,300,300"></iframe>');
    const snapshot = prepareDomSnapshot();
    const expected = { status: 'cross_origin_iframe', iframeHost: 'pay.test:8443' };
    expect(await resolveDomAt(pin(50, 50), snapshot)).toEqual(expected);
    $('iframe').remove();
    expect(await resolveDomAt(pin(50, 50), snapshot)).toEqual(expected);
  });

  it('leaves the host out when there is none', async () => {
    render('<iframe sandbox srcdoc="x" data-rect="0,0,300,300"></iframe>');
    Object.defineProperty($('iframe'), 'contentDocument', { value: null });
    vi.spyOn($('iframe'), 'baseURI', 'get').mockReturnValue('about:blank');
    const result = await resolveDomAt(pin(50, 50), prepareDomSnapshot());
    expect(result).toEqual({ status: 'cross_origin_iframe' });
  });
});

describe('boxes', () => {
  beforeEach(() =>
    render(`<section data-rect="0,0,500,400"><h2 data-rect="200,150,100,100">Title</h2></section>`),
  );

  it('takes the element most sample points agree on', async () => {
    const result = await resolveDomAt(box(0, 0, 500, 400), prepareDomSnapshot());
    expect(matchOf(result).tagName).toBe('section');
  });

  it('accepts a box drawn slightly around the target', async () => {
    const result = await resolveDomAt(box(195, 145, 110, 110), prepareDomSnapshot());
    expect(matchOf(result).tagName).toBe('h2');
  });

  it('accepts a box without area', async () => {
    const result = await resolveDomAt(box(250, 200, 0, 0), prepareDomSnapshot());
    expect(matchOf(result).tagName).toBe('h2');
  });

  it('rejects an invalid shape', async () => {
    const shape: AnnotationShape = { kind: 'box', bboxPct: { x: 90, y: 0, w: 20, h: 1 } };
    await expect(resolveDomAt(shape, prepareDomSnapshot())).rejects.toThrow(/exceed 100/);
  });
});

describe('text', () => {
  const textAt = async (html: string) => {
    render(`<div data-rect="0,0,500,400">${html}</div>`);
    return matchOf(await resolveDomAt(pin(1, 399), prepareDomSnapshot())).textSnippet;
  };

  it('contains visible text only', async () => {
    const html = `Seen <i>it</i><b style="display:none">none</b><b style="visibility:hidden">hid
      <u style="visibility:visible">den</u></b><b style="opacity:0">clear</b><script>js()</script>
      <textarea>typed</textarea><span data-private>secret</span>
      <span style="overflow-x:hidden" data-rect="0,0,1,1">reader</span>`;
    expect(await textAt(html)).toBe('Seen it den');
  });

  it.each([
    'filter:opacity(0)',
    'filter:blur(2px) opacity(0%)',
    'display:block;content-visibility:hidden',
    'position:absolute;clip:rect(0,0,0,0)',
    'position:absolute;clip:rect(1px, 1px, 1px, 1px)',
    'clip-path:inset(100%)',
    'clip-path:inset(50%)',
    'clip-path:inset(0% 100% 0% 0%)',
    'clip-path:circle(0px at 50% 50%)',
    'display:block;transform:matrix(0, 0, 0, 0, 0, 0)',
    'display:block;scale:0',
    'color:transparent',
    'color:rgba(255, 0, 0, 0)',
    'font-size:0',
  ])('leaves out text hidden by %s', async (style) => {
    expect(await textAt(`Seen <b style="${style}">GHOST</b> End`)).toBe('Seen End');
  });

  it.each([
    'filter:opacity(0.5)',
    'content-visibility:hidden;display:inline',
    'clip:rect(0,0,0,0)',
    'clip-path:inset(40%)',
    'clip-path:inset(100px)',
    'display:inline;transform:matrix(0, 0, 0, 0, 0, 0)',
    'display:block;transform:matrix(0, 1, -1, 0, 0, 0)',
    'color:rgb(0, 0, 0)',
    'color:transparent;background-clip:text',
    'color:transparent;text-shadow:0 0 2px red',
    'opacity:0.01',
  ])('keeps text that %s does not hide', async (style) => {
    expect(await textAt(`Seen <b style="${style}">SHOWN</b> End`)).toMatch(/^Seen SHOWN End$/);
  });

  it('leaves out text that is moved off the page', async () => {
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(-9999, 0, 50, 20));
    expect(await textAt('Seen <b style="text-indent:-9999px">GHOST</b> End')).toBe('Seen End');
    const moved = '<b style="position:absolute" data-rect="-9999,0,50,20">GHOST</b>';
    expect(await textAt(`Seen ${moved} End`)).toBe('Seen End');
  });

  it('leaves out closed details and fallbacks', async () => {
    const html = 'Seen <details><summary>More</summary>GHOST</details><canvas>GHOST</canvas>';
    expect(await textAt(html)).toBe('Seen More');
    expect(await textAt('<details open><summary>More</summary> text</details>')).toBe('More text');
  });

  it('is cut at 120 characters without splitting an emoji', async () => {
    expect(await textAt('a'.repeat(121))).toBe('a'.repeat(120));
    expect(await textAt('a'.repeat(119) + '😀😀')).toBe('a'.repeat(119));
  });

  it('is left out when there is none', async () => {
    expect(await textAt('  ')).toBeUndefined();
  });

  it('never leaks private content through any field', async () => {
    render(`<div data-private data-rect="0,0,500,400"><p aria-label="Alice" class="alice"
      data-name="alice" data-rect="0,0,500,400">Alice Smith</p></div>`);
    const match = matchOf(await resolveDomAt(pin(1, 1), prepareDomSnapshot()));
    expect(match.tagName).toBe('p');
    expect(JSON.stringify(match).toLowerCase()).not.toContain('alice');
  });

  it('ignores a ticking clock inside a large container', async () => {
    render(`<div data-rect="0,0,500,400">${'word '.repeat(40)}<time>10:00</time></div>`);
    const snapshot = prepareDomSnapshot();
    $('time').textContent = '10:01';
    expect(matchOf(await resolveDomAt(pin(1, 1), snapshot)).confidence).toBe('high');
  });
});

describe('source lookup', () => {
  const raw = {
    framework: 'vue',
    filePath: '/Users/alice/work/shop/src/Save.vue',
    line: 3,
    componentStack: ['Save'],
  };
  const lookUp = (locateSource: () => unknown) =>
    resolveDomAt(pin(110, 140), prepareDomSnapshot(), { locateSource }).then(matchOf);

  it('adds sanitized source information when turned on', async () => {
    expect((await lookUp(async () => raw)).source).toEqual({
      framework: 'vue',
      relativeFilePath: 'src/Save.vue',
      line: 3,
      componentStack: ['Save'],
    });
  });

  it.each([
    ['throws', () => { throw new Error('no'); }],
    ['returns nothing', () => null],
    ['returns garbage', () => ({ framework: 'evil', filePath: 'src/a.ts' })],
  ])('keeps the match when the lookup %s', async (_name, locateSource) => {
    const match = await lookUp(locateSource);
    expect(match.tagName).toBe('button');
    expect(match).not.toHaveProperty('source');
  });

  it('gives up on a lookup that never answers', async () => {
    vi.useFakeTimers();
    try {
      const pending = lookUp(() => new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(5000);
      expect(await pending).not.toHaveProperty('source');
    } finally {
      vi.useRealTimers();
    }
  });

  it('is not asked about an element that is gone', async () => {
    render(MENU);
    const snapshot = prepareDomSnapshot();
    $('#menu').remove();
    const locateSource = vi.fn();
    await resolveDomAt(pin(50, 140), snapshot, { locateSource });
    expect(locateSource).not.toHaveBeenCalled();
  });
});

it('stops when aborted', async () => {
  const signal = AbortSignal.abort(new Error('cancelled'));
  await expect(resolveDomAt(pin(1, 1), prepareDomSnapshot(), { signal })).rejects.toThrow('cancelled');
});
