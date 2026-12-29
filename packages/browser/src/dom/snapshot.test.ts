// @vitest-environment happy-dom
import { assertBBoxPct } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { $, attachShadow, installLayout, render, setWindow } from '../../test/dom-fixture.js';
import { prepareDomSnapshot, recheckSnapshot } from './snapshot.js';
import { isTransparent } from './style.js';
import { measureViewport } from './viewport.js';

beforeEach(installLayout);
afterEach(() => vi.restoreAllMocks());

const tags = (snapshot = prepareDomSnapshot()) =>
  snapshot.nodes.filter((n) => n.details).map((n) => n.tag);

describe('prepareDomSnapshot', () => {
  it('records visible elements with their path, as plain JSON', () => {
    render(`<ul data-rect="0,0,100,100"><li></li><li id="b" data-testid="row"
      data-rect="0,50,100,50">Two</li></ul>`);
    const snapshot = prepareDomSnapshot();
    expect(snapshot).toMatchObject({
      viewport: { w: 1000, h: 500 },
      scroll: { x: 0, y: 0 },
      truncated: false,
      stale: false,
      sensitiveRects: [],
    });
    expect(tags(snapshot)).toEqual(['html', 'body', 'ul', 'li']);
    expect(snapshot.nodes.at(-1)).toEqual({
      parentIndex: 2,
      tag: 'li',
      nth: 2,
      details: {
        id: 'b',
        testId: 'row',
        text: 'Two',
        fingerprint: 'Two',
        paint: 'content',
        rect: { x: 0, y: 50, w: 100, h: 50 },
      },
    });
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
  });

  it('skips what cannot be seen', () => {
    render(`
      <p data-rect="0,600,10,10">below the fold</p>
      <p data-rect="1000,0,10,10">touching the edge from outside</p>
      <p data-rect="0,0,10,10" style="display:none">x</p>
      <p data-rect="0,0,10,10" style="visibility:hidden">x</p>
      <p data-rect="0,0,10,10" style="opacity:0">x</p>
      <p data-rect="0,0,10,10" style="filter:opacity(0)">x</p>
      <div data-rect="0,0,10,10" style="clip-path:inset(50%)"><p data-rect="0,0,10,10">x</p></div>
      <p data-rect="0,0,10,10" style="pointer-events:none"></p>
      <p data-rect="0,0,0,10">x</p>`);
    expect(tags()).toEqual(['html', 'body']);
  });

  it('records paint order for non-clickable overlays and overlapping unrelated nodes', () => {
    render(`<button data-rect="0,0,100,50">Under</button>
      <div data-rect="0,0,100,50" style="pointer-events:none">Over</div>`);
    expect(prepareDomSnapshot().nodes.at(-1)).toMatchObject({
      tag: 'div',
      details: { text: 'Over', over: [2] },
    });
    expect(document.adoptedStyleSheets).toEqual([]);

    render(`<p data-rect="0,0,400,100"></p><div data-rect="0,0,100,100"><b data-rect="0,0,100,100"></b></div>
      <i data-rect="150,0,100,100"></i>`);
    expect(prepareDomSnapshot().nodes.map((n) => [n.tag, n.details?.over])).toEqual([
      ['html', undefined],
      ['body', undefined],
      ['p', undefined],
      ['div', [2]],
      ['b', [2]],
      ['i', [2]],
    ]);
  });

  it('keeps invisible ancestors as path steps and preserves full path from a subtree root', () => {
    render('<div><b data-rect="0,0,10,10">x</b></div>');
    const nested = prepareDomSnapshot().nodes;
    expect(nested[2]).toEqual({ parentIndex: 1, tag: 'div', nth: 1 });
    expect(nested[3]).toMatchObject({ parentIndex: 2, tag: 'b' });

    render('<div data-rect="0,0,9,9"></div><div data-rect="0,0,9,9"><b data-rect="0,0,9,9"></b></div>');
    const { nodes } = prepareDomSnapshot($('div:nth-of-type(2)'));
    expect(nodes.map((n) => [n.tag, n.nth, n.details !== undefined])).toEqual([
      ['html', 1, false],
      ['body', 1, false],
      ['div', 2, true],
      ['b', 1, true],
    ]);
  });

  it('enforces node budgets and truncates on huge pages of hidden elements', () => {
    render('<p data-rect="0,0,10,10"></p>'.repeat(10));
    for (const [maxNodes, expected] of [
      [0, 0],
      [3, 3],
      [12, 12],
      [13, 12],
    ] as const) {
      const snapshot = prepareDomSnapshot(document, { maxNodes });
      expect(snapshot.nodes, `maxNodes=${maxNodes}`).toHaveLength(expected);
      expect(snapshot.truncated, `maxNodes=${maxNodes}`).toBe(maxNodes < 12);
    }

    render('<p></p>'.repeat(100));
    expect(prepareDomSnapshot(document, { maxNodes: 5 }).truncated).toBe(true);
  });

  it('rejects negative and NaN node budgets', () => {
    render('');
    for (const maxNodes of [-1, Number.NaN]) {
      expect(() => prepareDomSnapshot(document, { maxNodes }), String(maxNodes)).toThrow(RangeError);
    }
  });
});

describe('sensitive areas', () => {
  const rects = (html: string) => {
    render(html);
    const { sensitiveRects } = prepareDomSnapshot();
    for (const rect of sensitiveRects) assertBBoxPct(rect);
    return sensitiveRects;
  };
  const AT = 'data-rect="100,50,200,100"';
  const found = [{ x: 10, y: 10, w: 20, h: 20 }];

  it('finds all sensitive form-field, private-marker, and cross-origin iframe variants', () => {
    const cases = [
      `<input type="password" ${AT}>`,
      `<input type="PASSWORD" ${AT}>`,
      `<input type="text" autocomplete="current-password" ${AT}>`,
      `<input autocomplete="cc-number" ${AT}>`,
      `<input autocomplete="section-pay billing CC-CSC" ${AT}>`,
      `<select autocomplete="cc-exp-month" ${AT}></select>`,
      `<input name="cardnumber" ${AT}>`,
      `<input type="tel" id="payment-cardNumber" ${AT}>`,
      `<input type="text" name="checkout[credit_card_number]" ${AT}>`,
      `<input id="CC-Number" ${AT}>`,
      `<input name="ccnum" ${AT}>`,
      `<input name="CVV2" ${AT}>`,
      `<input id="card_cvc" ${AT}>`,
      `<input inputmode="numeric" maxlength="19" ${AT}>`,
      `<div data-private ${AT}>x</div>`,
      `<iframe src="https://other.test/" ${AT}></iframe>`,
    ];
    for (const html of cases) {
      expect(rects(html), html).toEqual(found);
    }
  });

  it('ignores non-sensitive, hidden, off-viewport, and unboxed elements', () => {
    const cases = [
      `<input type="text" autocomplete="email" ${AT}>`,
      `<input type="password" ${AT} style="display:none">`,
      `<input name="discard-number" ${AT}>`,
      `<input id="card-title" ${AT}>`,
      `<input type="checkbox" name="cvc" ${AT}>`,
      `<div id="cardnumber" ${AT}></div>`,
      `<input inputmode="numeric" maxlength="6" ${AT}>`,
      `<input maxlength="16" ${AT}>`,
      '<input type="password" data-rect="100,600,200,100">',
      '<input type="password">',
    ];
    for (const html of cases) {
      expect(rects(html), html).toEqual([]);
    }
  });

  it('cuts at the viewport edges', () => {
    const html = '<input type="password" data-rect="900,-50,300,100">';
    expect(rects(html)).toEqual([{ x: 90, y: 0, w: 10, h: 10 }]);
  });

  it('covers private content that sticks out or has no box of its own', () => {
    const child = '<b data-rect="100,50,200,100">x</b>';
    expect(rects(`<div data-private data-rect="100,50,10,10">${child}</div>`)).toEqual(found);
    expect(rects(`<div data-private style="display:contents">${child}</div>`)).toEqual(found);
    const clipped = `<div data-private style="overflow-x:hidden" data-rect="100,50,100,50">${child}</div>`;
    expect(rects(clipped)).toEqual([{ x: 10, y: 10, w: 10, h: 10 }]);
  });

  it('looks into nested shadow roots and is not limited by the budget', () => {
    render('<p data-rect="0,0,9,9"></p>'.repeat(20) + '<x-a data-rect="0,0,500,400"></x-a>');
    const outer = attachShadow($('x-a'), '<x-b></x-b>');
    attachShadow($('x-b', outer), `<input type="password" ${AT}>`);
    const snapshot = prepareDomSnapshot(document, { maxNodes: 1 });
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.sensitiveRects).toEqual(found);
  });

  it('never reads the value of a card field', () => {
    render(`<input name="cardnumber" ${AT}>`);
    const value = vi.fn(() => '4111');
    Object.defineProperty($('input'), 'value', { get: value });
    expect(prepareDomSnapshot().sensitiveRects).toEqual(found);
    expect(value).not.toHaveBeenCalled();
  });

  it('still covers a password field that a filter hides, in case the judgement is wrong', () => {
    expect(rects(`<input type="password" style="filter:opacity(0)" ${AT}>`)).toEqual(found);
  });

  it('covers a same-origin frame only if it holds something sensitive', () => {
    const inFrame = (html: string) => {
      render(`<iframe ${AT}></iframe>`);
      const inner = document.implementation.createHTMLDocument();
      inner.body.innerHTML = html;
      Object.defineProperty($('iframe'), 'contentDocument', { value: inner });
      return prepareDomSnapshot().sensitiveRects;
    };
    expect(inFrame('<p>x</p>')).toEqual([]);
    expect(inFrame('<input type="password">')).toEqual(found);
  });
});

describe('areas that cannot be inspected', () => {
  const AT = 'data-rect="100,50,200,100"';
  const found = [{ x: 10, y: 10, w: 20, h: 20 }];
  const areas = () => {
    // happy-dom gives every element a box; elements without `data-rect` stand for unslotted ones.
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      const rects = this.hasAttribute('data-rect') ? [this.getBoundingClientRect()] : [];
      return Object.assign(rects, { item: (i: number) => rects[i] ?? null });
    });
    return prepareDomSnapshot().uninspectableRects;
  };

  it('reports closed shadow roots and hosts whose own children are not shown', () => {
    render(`<x-login ${AT}></x-login>`);
    $('x-login').attachShadow({ mode: 'closed' }).innerHTML = '<input type="password">';
    expect(areas()).toEqual(found);
    expect(prepareDomSnapshot().sensitiveRects).toEqual([]);

    vi.restoreAllMocks();
    installLayout();
    render(`<x-login ${AT}><b>fallback</b></x-login>`);
    expect(areas()).toEqual(found);
  });

  it('ignores readable custom elements and keeps uninspectable areas across recheck', () => {
    render(`<x-a ${AT}><b ${AT}>x</b></x-a><x-b ${AT}>text</x-b><x-c></x-c><x-d ${AT}></x-d>
      <x-e ${AT} style="display:none"></x-e><x-zero-w data-rect="100,50,0,100"></x-zero-w>
      <x-zero-h data-rect="100,50,200,0"></x-zero-h><div ${AT}></div><div id="closed-div" ${AT}></div>`);
    attachShadow($('x-d'), '<p>open</p>');
    $('x-zero-w').attachShadow({ mode: 'closed' }).innerHTML = '<input type="password">';
    $('x-zero-h').attachShadow({ mode: 'closed' }).innerHTML = '<input type="password">';
    $('#closed-div').attachShadow({ mode: 'closed' }).innerHTML = '<input type="password">';
    expect(areas()).toEqual([]);

    vi.restoreAllMocks();
    installLayout();
    render(`<x-login ${AT}></x-login>`);
    const snapshot = prepareDomSnapshot();
    $('x-login').setAttribute('data-rect', '100,250,200,100');
    const { uninspectableRects } = recheckSnapshot(snapshot);
    expect(uninspectableRects).toEqual([...found, { x: 10, y: 50, w: 20, h: 20 }]);
  });
});

describe('recheckSnapshot', () => {
  const PAGE = '<p data-rect="0,0,10,10">x</p><p data-rect="0,20,10,10">y</p>';
  beforeEach(() => render(PAGE));

  it('leaves an unchanged page alone and tolerates sub-pixel movement', () => {
    const snapshot = prepareDomSnapshot();
    expect(recheckSnapshot(snapshot)).toEqual(snapshot);

    $('p').setAttribute('data-rect', '0.4,0,10,10');
    expect(recheckSnapshot(snapshot).stale).toBe(false);
  });

  it('notices scrolling, resizing, moved, or removed elements without mutating its input', () => {
    const changes: Array<[string, () => void]> = [
      ['scrolling', () => setWindow({ scrollY: 30 })],
      ['resizing', () => setWindow({ innerWidth: 900 })],
      ['a moved element', () => $('p').setAttribute('data-rect', '0,5,10,10')],
      ['a removed element', () => $('p:last-child').remove()],
    ];
    for (const [label, change] of changes) {
      installLayout();
      render(PAGE);
      const snapshot = prepareDomSnapshot();
      change();
      expect(recheckSnapshot(snapshot).stale, label).toBe(true);
      expect(snapshot.stale, label).toBe(false);
    }
  });

  it('stays stale once stale and covers a moved password field at both positions', () => {
    const staleSnapshot = { ...prepareDomSnapshot(), stale: true };
    expect(recheckSnapshot(staleSnapshot).stale).toBe(true);

    render('<input type="password" data-rect="0,0,100,50">');
    const snapshot = prepareDomSnapshot();
    $('input').setAttribute('data-rect', '0,250,100,50');
    expect(recheckSnapshot(snapshot).sensitiveRects).toEqual([
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 0, y: 50, w: 10, h: 10 },
    ]);
  });
});

describe('measureViewport', () => {
  /** `content`: what is left of the probe beside a scrollbar of its own. */
  const measureWith = (
    rect: string,
    content = rect,
    client = [1000, 500],
    inner = { innerWidth: 1000, innerHeight: 500 },
  ) => {
    vi.restoreAllMocks();
    installLayout();
    render('');
    setWindow(inner);
    const create = document.createElement.bind(document);
    const sizes = [rect, content];
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const element = create(tag);
      element.setAttribute('data-rect', sizes.shift() ?? '');
      return element;
    });
    const root = document.documentElement;
    vi.spyOn(root, 'clientWidth', 'get').mockReturnValue(client[0]!);
    vi.spyOn(root, 'clientHeight', 'get').mockReturnValue(client[1]!);
    return measureViewport();
  };

  it('keeps fractional size, removes its probe, and falls back to window size when probe is off', () => {
    const before = document.documentElement.children.length;
    expect(measureWith('0,0,1000.36,500.64')).toEqual({ w: 1000.36, h: 500.64 });
    expect(document.documentElement.children).toHaveLength(before);

    expect(measureWith('0,0,985,250')).toEqual({ w: 1000, h: 500 });
  });

  // 110 % zoom: 1440 x 862 px are 1309.09 x 783.636 CSS px.
  const at110 = (rect: string, content: string, client: number[]) =>
    measureWith(rect, content, client, { innerWidth: 1309, innerHeight: 783 });

  it('adds missing scrollbar gutters and keeps measurements that already contain the scrollbar', () => {
    const scrollbarCases = [
      ['styled scrollbar of 15 CSS px', '0,0,1294.09,783.636', '0,0,1279.09,783.636', 1294],
      ['native scrollbar unscaled by zoom', '0,0,1295.454,783.636', '0,0,1281.818,783.636', 1295],
      ['page bar unlike probe', '0,0,1294.09,783.636', '0,0,1294.09,783.636', 1294],
    ] as const;
    for (const [label, rect, content, client] of scrollbarCases) {
      const { w, h } = at110(rect, content, [client, 783]);
      expect(w, label).toBeCloseTo(1309.09, 2);
      expect(h, label).toBe(783.636);
    }

    const size = at110('0,0,1309.09,783.636', '0,0,1294.09,783.636', [1294, 783]);
    expect(size).toEqual({ w: 1309.09, h: 783.636 });
  });
});

describe('isTransparent', () => {
  it('identifies transparent and zero-alpha CSS colors across notations', () => {
    for (const color of [
      'transparent',
      'rgba(0, 0, 0, 0)',
      'color(srgb 1 0 0 / 0)',
      'oklch(0.5 0.1 20 / 0)',
      'rgb(0 0 0 / 0%)',
    ]) {
      expect(isTransparent(color), color).toBe(true);
    }
    for (const color of [
      '',
      'rgb(0, 0, 0)',
      'rgba(0, 0, 0, 0.5)',
      'oklch(0 0 0)',
      'oklch(0 0 0 / 0.1)',
    ]) {
      expect(isTransparent(color), JSON.stringify(color)).toBe(false);
    }
  });
});
