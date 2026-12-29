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
  it('describes the live element with high confidence and works on a JSON-roundtripped snapshot', async () => {
    const snapshot = prepareDomSnapshot();
    const match = matchOf(await resolveDomAt(pin(110, 140), snapshot));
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

    const roundTripped = JSON.parse(JSON.stringify(snapshot));
    expect(matchOf(await resolveDomAt(pin(10, 210), roundTripped)).confidence).toBe('high');
  });

  it('maps percent to `surfaceRect` for media and hides the overlay during hit testing only', async () => {
    const snapshot = prepareDomSnapshot();
    const surfaceRect = { x: 0, y: 200, w: 400, h: 50 };
    const shape: AnnotationShape = { kind: 'pin', pointPct: { x: 50, y: 50 } };
    expect(matchOf(await resolveDomAt(shape, snapshot, { surfaceRect })).tagName).toBe('p');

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

  it('names painted non-clickable overlays first (coloured box, svg shape, picture)', async () => {
    const paintedCases = [
      ['a coloured box', `<i ${AT} style="pointer-events:none;background-color:red"></i>`, 'low i'],
      ['an svg shape', `<svg ${THROUGH} ${AT}><rect ${THROUGH} ${AT}></rect></svg>`, 'low svg'],
      ['a picture', `<img ${AT} style="pointer-events:none">`, 'low img'],
    ] as const;
    for (const [label, overlay, expected] of paintedCases) {
      expect(await candidates(UNDER + overlay), label).toEqual([expected, 'low button UNDER']);
    }
  });

  it('cannot order inert, inert-tree, or pointer-events:none !important overlays', async () => {
    const unorderedCases = [
      ['inert', `<div inert ${AT}>OVERLAY</div>`],
      ['part of an inert tree', `<section inert><div ${AT}>OVERLAY</div></section>`],
      ['out of reach', `<div ${AT} style="pointer-events:none !important">OVERLAY</div>`],
    ] as const;
    for (const [label, overlay] of unorderedCases) {
      const answer = await candidates(UNDER + overlay);
      expect(answer, label).toHaveLength(2);
      expect(answer, label).toEqual(expect.arrayContaining(['low div OVERLAY', 'low button UNDER']));
    }
  });

  it('ignores cut-off inert content and finds overlays inside open shadow roots', async () => {
    const collapsed = `<div inert style="overflow-x:hidden" data-rect="0,0,200,0"><p ${AT}>x</p></div>`;
    expect(await candidates(UNDER + collapsed)).toEqual(['high button UNDER']);

    render(`${UNDER}<x-over data-rect="0,0,200,50"></x-over>`);
    attachShadow($('x-over'), `<b ${AT} style="pointer-events:none">OVERLAY</b>`);
    const result = await resolveDomAt(pin(50, 25), prepareDomSnapshot());
    expect(result).toMatchObject({ matches: [{ tagName: 'b', confidence: 'low' }, {}] });
  });

  it('does not vouch for closed-shadow hosts or pseudo-element-only overlays', async () => {
    expect(await candidates(`${UNDER}<x-over ${AT}></x-over>`)).toEqual([
      'low x-over',
      'low button UNDER',
    ]);

    const compute = getComputedStyle;
    vi.stubGlobal('getComputedStyle', (element: Element, pseudo?: string) => {
      if (pseudo !== '::after' || element.localName !== 'div') return compute(element, pseudo);
      const style = document.createElement('i').style;
      style.setProperty('content', '"OVERLAY"');
      return style;
    });
    try {
      expect(await candidates(`${UNDER}<div ${AT}></div>`)).toEqual(['low div', 'low button UNDER']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps `high` when non-obscuring layers, icons, clickable overlay children, or disabled buttons match', async () => {
    const highCases = [
      ['a transparent layer that lets clicks through', `${UNDER}<div ${AT} style="pointer-events:none"></div>`, 'high button UNDER'],
      ['an overlay that lies below', `<div ${AT} style="pointer-events:none">OVERLAY</div>${UNDER}`, 'high button UNDER'],
      ['the icon of a button', `<button ${AT}><svg ${THROUGH} ${AT}><rect ${THROUGH} ${AT}></rect></svg></button>`, 'high button'],
      ['a clickable child of an overlay', `${UNDER}<div style="pointer-events:none"><b ${AT}>OVERLAY</b></div>`, 'high b OVERLAY'],
      ['a disabled button', `${UNDER}<button disabled ${AT}>OFF</button>`, 'high button OFF'],
    ] as const;
    for (const [label, html, expected] of highCases) {
      expect(await candidates(html), label).toEqual([expected]);
    }
  });

  it('prefers what is seen over an invisible click-catcher and drops certainty on partly covered boxes', async () => {
    expect(await candidates(`${UNDER}<div ${AT}></div>`)).toEqual(['low button UNDER', 'low div']);

    const cover = '<div data-rect="0,0,60,50" style="pointer-events:none">OVERLAY</div>';
    expect(await candidates(UNDER + cover, box(0, 0, 200, 50))).toEqual([
      'low button UNDER',
      'low div OVERLAY',
    ]);
  });

  it('notices a gone passing overlay while ignoring a removed empty container', async () => {
    render(`${UNDER}<div ${AT} style="pointer-events:none">TOAST</div>`);
    const snapshot = prepareDomSnapshot();
    $('div').remove();
    const match = matchOf(await resolveDomAt(pin(50, 25), snapshot));
    expect(match).toMatchObject({ tagName: 'div', confidence: 'low', textSnippet: 'TOAST' });

    render(`${UNDER}<div ${AT}></div>`);
    const emptySnap = prepareDomSnapshot();
    $('div').remove();
    expect(matchOf(await resolveDomAt(pin(50, 25), emptySnap)).confidence).toBe('high');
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
  it('names the menu item, not what is under it, after the menu was removed or hidden', async () => {
    const closeCases: Array<[string, () => void]> = [
      ['removed', () => $('#menu').remove()],
      ['hidden', () => ($('#menu').style.display = 'none')],
    ];
    for (const [label, close] of closeCases) {
      render(MENU);
      const snapshot = prepareDomSnapshot();
      close();
      const match = matchOf(await resolveDomAt(pin(50, 140), snapshot));
      expect(match, label).toMatchObject({ tagName: 'a', confidence: 'low', textSnippet: 'Delete' });
      expect(match.cssSelector, label).toBe('#menu > a:nth-of-type(2)');
      expect(match, label).not.toHaveProperty('computedStyles');
    }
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

  it('keeps the menu item when partly covered text below it was removed or moved', async () => {
    const changes: Array<[string, () => void]> = [
      ['removed', () => $('main p').remove()],
      ['moved', () => $('main p').setAttribute('data-rect', '0,300,400,100')],
    ];
    for (const [label, change] of changes) {
      render(MENU);
      const snapshot = prepareDomSnapshot();
      change();
      expect(matchOf(await resolveDomAt(pin(50, 140), snapshot)), label).toMatchObject({
        tagName: 'a',
        confidence: 'high',
        textSnippet: 'Delete',
      });
    }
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

  it('ignores new text below and gives up when corner-only overlap hides paint order', async () => {
    render('<p data-rect="0,0,100,100">One</p><div data-rect="80,80,100,100">Two</div>');
    const textSnap = prepareDomSnapshot();
    $('p').textContent = 'Changed';
    expect(matchOf(await resolveDomAt(pin(90, 90), textSnap))).toMatchObject({
      tagName: 'div',
      confidence: 'high',
    });

    // They overlap in a corner only, so neither centre shows both.
    render('<p data-rect="0,0,100,100">One</p><div data-rect="80,80,100,100">Two</div>');
    const orderSnap = prepareDomSnapshot();
    $('div').remove();
    expect(await resolveDomAt(pin(90, 90), orderSnap)).toMatchObject({ status: 'unavailable' });
  });

  it('marks a recycled node or recycled list row as stale with old text', async () => {
    const pageSnap = prepareDomSnapshot();
    $('p').textContent = 'Recycled row';
    expect(matchOf(await resolveDomAt(pin(10, 210), pageSnap))).toMatchObject({
      tagName: 'p',
      confidence: 'stale',
      textSnippet: 'First paragraph',
    });

    render(`<ul data-rect="0,0,500,100"><li data-rect="0,0,500,50">
      <span data-rect="0,0,100,50">Alice</span><button data-rect="400,0,50,50">Delete</button>
    </li></ul>`);
    const rowSnap = prepareDomSnapshot();
    expect(matchOf(await resolveDomAt(pin(410, 10), rowSnap)).confidence).toBe('high');
    $('span').textContent = 'Bob';
    expect(matchOf(await resolveDomAt(pin(410, 10), rowSnap)).confidence).toBe('stale');
  });

  it('marks moved elements stale and looks below elements that appeared later', async () => {
    const moveSnap = prepareDomSnapshot();
    $('p').setAttribute('data-rect', '0,300,400,50');
    expect(matchOf(await resolveDomAt(pin(10, 210), moveSnap))).toMatchObject({
      confidence: 'stale',
      textSnippet: 'First paragraph',
    });

    render(PAGE);
    const toastSnap = prepareDomSnapshot();
    document.body.insertAdjacentHTML('beforeend', '<aside data-rect="0,0,1000,500">Toast</aside>');
    expect(matchOf(await resolveDomAt(pin(10, 210), toastSnap))).toMatchObject({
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
  it('gives low confidence when truncated by budget and unavailable for an empty snapshot', async () => {
    const snapshot = prepareDomSnapshot(document, { maxNodes: 3 });
    expect(snapshot.truncated).toBe(true);
    expect(matchOf(await resolveDomAt(pin(110, 140), snapshot))).toMatchObject({
      tagName: 'button',
      confidence: 'low',
    });

    document.body.innerHTML = '';
    const empty = { ...prepareDomSnapshot(), nodes: [] };
    expect(await resolveDomAt(pin(1, 1), empty)).toMatchObject({ status: 'unavailable' });
  });
});

describe('cross-origin frames', () => {
  it('returns only the host for cross-origin iframes and omits host when none exists', async () => {
    render('<iframe src="https://pay.test:8443/checkout?token=1" data-rect="0,0,300,300"></iframe>');
    const snapshot = prepareDomSnapshot();
    const expected = { status: 'cross_origin_iframe', iframeHost: 'pay.test:8443' };
    expect(await resolveDomAt(pin(50, 50), snapshot)).toEqual(expected);
    $('iframe').remove();
    expect(await resolveDomAt(pin(50, 50), snapshot)).toEqual(expected);

    render('<iframe sandbox srcdoc="x" data-rect="0,0,300,300"></iframe>');
    Object.defineProperty($('iframe'), 'contentDocument', { value: null });
    vi.spyOn($('iframe'), 'baseURI', 'get').mockReturnValue('about:blank');
    expect(await resolveDomAt(pin(50, 50), prepareDomSnapshot())).toEqual({
      status: 'cross_origin_iframe',
    });
  });
});

describe('boxes', () => {
  beforeEach(() =>
    render(`<section data-rect="0,0,500,400"><h2 data-rect="200,150,100,100">Title</h2></section>`),
  );

  it('picks the majority element and accepts slightly larger or zero-area boxes', async () => {
    const snapshot = prepareDomSnapshot();
    expect(matchOf(await resolveDomAt(box(0, 0, 500, 400), snapshot)).tagName).toBe('section');
    expect(matchOf(await resolveDomAt(box(195, 145, 110, 110), snapshot)).tagName).toBe('h2');
    expect(matchOf(await resolveDomAt(box(250, 200, 0, 0), snapshot)).tagName).toBe('h2');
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

  it('leaves out text hidden by CSS filter, content-visibility, clip, clip-path, transform, scale, color, or font-size', async () => {
    const hiddenStyles = [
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
    ];
    for (const style of hiddenStyles) {
      expect(await textAt(`Seen <b style="${style}">GHOST</b> End`), style).toBe('Seen End');
    }
  });

  it('keeps text that partial opacity, inline/unpositioned styles, or text-clip/shadow do not hide', async () => {
    const visibleStyles = [
      'filter:opacity(0.5)',
      'content-visibility:hidden;display:inline',
      'clip:rect(0,0,0,0)',
      'clip-path:inset(40%)',
      'clip-path:inset(100px)',
      'display:inline;transform:matrix(0, 0, 0, 0, 0, 0)',
      'display:block;transform:matrix(0, 1, -1, 0, 0, 0)',
      'color:rgb(0, 0, 0)',
      'color:rgb(255, 255, 255);background-color:rgb(255, 255, 255)',
      'color:transparent;background-clip:text',
      'color:transparent;text-shadow:0 0 2px red',
      'opacity:0.01',
      'opacity:0.05',
    ];
    for (const style of visibleStyles) {
      expect(await textAt(`Seen <b style="${style}">SHOWN</b> End`), style).toMatch(/^Seen SHOWN End$/);
    }

    // BRW-05: low non-zero opacity and matching foreground/background colors still resolve as visible.
    render(
      '<p data-rect="0,0,200,50" style="opacity:0.05;color:rgb(255, 255, 255);background-color:rgb(255, 255, 255)">SHOWN</p>',
    );
    expect(matchOf(await resolveDomAt(pin(10, 10), prepareDomSnapshot()))).toMatchObject({
      tagName: 'p',
      confidence: 'high',
      textSnippet: 'SHOWN',
    });
  });

  it('leaves out off-page text, closed details, and canvas fallbacks', async () => {
    const spy = vi
      .spyOn(Range.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(-9999, 0, 50, 20));
    expect(await textAt('Seen <b style="text-indent:-9999px">GHOST</b> End')).toBe('Seen End');
    spy.mockRestore();

    const moved = '<b style="position:absolute" data-rect="-9999,0,50,20">GHOST</b>';
    expect(await textAt(`Seen ${moved} End`)).toBe('Seen End');

    const html = 'Seen <details><summary>More</summary>GHOST</details><canvas>GHOST</canvas>';
    expect(await textAt(html)).toBe('Seen More');
    expect(await textAt('<details open><summary>More</summary> text</details>')).toBe('More text');
  });

  it('cuts at 120 characters without splitting emoji and omits blank text', async () => {
    expect(await textAt('a'.repeat(121))).toBe('a'.repeat(120));
    expect(await textAt('a'.repeat(119) + '😀😀')).toBe('a'.repeat(119));
    expect(await textAt('  ')).toBeUndefined();
  });

  it('never leaks private content through any field and ignores a ticking clock in a large container', async () => {
    render(`<div data-private data-rect="0,0,500,400"><p aria-label="Alice" class="alice"
      data-name="alice" data-rect="0,0,500,400">Alice Smith</p></div>`);
    const match = matchOf(await resolveDomAt(pin(1, 1), prepareDomSnapshot()));
    expect(match.tagName).toBe('p');
    expect(JSON.stringify(match).toLowerCase()).not.toContain('alice');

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

  it('keeps the match when the lookup throws, returns nothing, or returns garbage', async () => {
    const badLookups: Array<[string, () => unknown]> = [
      ['throws', () => { throw new Error('no'); }],
      ['returns nothing', () => null],
      ['returns garbage', () => ({ framework: 'evil', filePath: 'src/a.ts' })],
    ];
    for (const [label, locateSource] of badLookups) {
      const match = await lookUp(locateSource);
      expect(match.tagName, label).toBe('button');
      expect(match, label).not.toHaveProperty('source');
    }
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
