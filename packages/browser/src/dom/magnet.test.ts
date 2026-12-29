// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { $, attachShadow, installLayout, render } from '../../test/dom-fixture.js';
import { findMagneticTarget, seenBoxOf } from './magnet.js';

beforeEach(installLayout);
afterEach(() => vi.restoreAllMocks());

describe('findMagneticTarget', () => {
  it('returns target rect, tag, label, and top/right/bottom/left edge midpoints', () => {
    render('<button id="save-btn" data-rect="100,200,120,40">Save changes</button>');
    const target = findMagneticTarget({ x: 150, y: 220 });
    expect(target).not.toBeNull();
    expect(target).toEqual({
      element: $('button'),
      rect: { x: 100, y: 200, w: 120, h: 40 },
      tagName: 'button',
      label: 'button#save-btn',
      edgeMidpoints: [
        { x: 160, y: 200 },
        { x: 220, y: 220 },
        { x: 160, y: 240 },
        { x: 100, y: 220 },
      ],
    });
  });

  it('ignores the annotator host and elements inside its open shadow root', () => {
    render(`
      <button data-testid="cta" data-rect="50,50,100,40">Submit</button>
      <pinmark-annotator data-rect="0,0,1000,500"></pinmark-annotator>
    `);
    const host = $('pinmark-annotator');
    attachShadow(host, '<div class="overlay" data-rect="0,0,1000,500">Overlay</div>');

    const target = findMagneticTarget({ x: 80, y: 70 }, { ignoreHost: host });
    expect(target?.element).toBe($('button'));
    expect(target?.label).toBe('button[cta]');
  });

  it('returns null on empty background or invalid points', () => {
    render('<button data-rect="10,10,50,30">Hi</button>');
    expect(findMagneticTarget({ x: 500, y: 400 })).toBeNull();
    expect(findMagneticTarget({ x: Number.NaN, y: 10 })).toBeNull();
  });

  it('finds elements inside open shadow roots and pointer-events: none overlays', () => {
    render(`
      <x-card data-rect="0,0,300,200"></x-card>
      <div style="pointer-events:none;background-color:red" data-rect="400,100,80,40">Badge</div>
    `);
    const root = attachShadow($('x-card'), '<button data-rect="20,20,100,40">Inside shadow</button>');

    const shadowTarget = findMagneticTarget({ x: 50, y: 30 });
    expect(shadowTarget?.element).toBe($('button', root));
    expect(shadowTarget?.label).toBe('button "Inside shadow"');

    const overlayTarget = findMagneticTarget({ x: 420, y: 120 });
    expect(overlayTarget?.element).toBe($('div'));
    expect(document.adoptedStyleSheets).toEqual([]);
  });

  it('never leaks private text or generated IDs in target labels', () => {
    render(`
      <div data-sensitive aria-label="Secret Balance" data-rect="0,0,200,40">$99,000</div>
      <button id=":r0:" data-rect="0,60,200,40">Click me</button>
    `);
    expect(findMagneticTarget({ x: 50, y: 20 })?.label).toBe('div');
    expect(findMagneticTarget({ x: 50, y: 80 })?.label).toBe('button "Click me"');
  });
});

describe('seenBoxOf', () => {
  it('tightens unboxed text wrappers to visible text-range bounds', () => {
    render('<h1 data-rect="0,0,900,40">Short heading</h1>');
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(() => {
      const rects = [new DOMRect(12, 8, 140, 24)];
      return Object.assign(rects, { item: (i: number) => rects[i] ?? null }) as unknown as DOMRectList;
    });
    expect(seenBoxOf($('h1'))).toEqual({ x: 12, y: 8, w: 140, h: 24 });
  });

  it('keeps the full CSS box for buttons and elements with a visible fill or border', () => {
    render(`
      <button data-rect="10,10,200,50">Save</button>
      <div id="filled" style="background-color:rgb(240,240,240)" data-rect="10,80,300,100">Card</div>
      <div id="bordered" style="border:1px solid rgb(0,0,0)" data-rect="10,200,300,100">Outlined</div>
    `);
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(() => {
      const rects = [new DOMRect(20, 20, 40, 16)];
      return Object.assign(rects, { item: (i: number) => rects[i] ?? null }) as unknown as DOMRectList;
    });
    expect(seenBoxOf($('button'))).toEqual({ x: 10, y: 10, w: 200, h: 50 });
    expect(seenBoxOf($('#filled'))).toEqual({ x: 10, y: 80, w: 300, h: 100 });
    expect(seenBoxOf($('#bordered'))).toEqual({ x: 10, y: 200, w: 300, h: 100 });
  });

  it('clamps tight text bounds to clipped containers', () => {
    render('<p style="overflow-x:hidden" data-rect="10,10,100,30">Overflowing text</p>');
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(() => {
      const rects = [new DOMRect(10, 12, 260, 20)];
      return Object.assign(rects, { item: (i: number) => rects[i] ?? null }) as unknown as DOMRectList;
    });
    expect(seenBoxOf($('p'))).toEqual({ x: 10, y: 12, w: 100, h: 20 });
  });
});
