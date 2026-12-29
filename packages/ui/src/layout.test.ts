import type { AnnotationFrame } from '@ua/core';
import { computeRenderedMediaRect } from '@ua/core';
import { describe, expect, it } from 'vitest';
import { clampToMedia, fullscreenLayout, inlineLayout, mediaStage, placeCard } from './layout.js';
import { exportFilename, imageOf, pngOf, textOf } from './payload.js';
import { defaultScopeKey } from './scope.js';

const media = (naturalW: number, naturalH: number, srcUrl?: string): AnnotationFrame => ({
  id: 'f',
  surface: { kind: 'media', mediaType: 'image', naturalW, naturalH, ...(srcUrl && { srcUrl }) },
  asset: { kind: 'url', url: 'https://a.example/x.png', reason: 'cors' },
  redactionMasks: [],
});

describe('fullscreen layout', () => {
  it('returns null without room and shows viewport screenshots at their fractional place', () => {
    expect(mediaStage({ w: 0, h: 0 })).toBeNull();
    expect(mediaStage({ w: 24, h: 400 })).toBeNull();
    expect(fullscreenLayout(media(10, 10), { w: 800, h: 100 })).toBeNull();

    const cssRect = { x: 0, y: 0, w: 1309.09, h: 783.636 };
    const frame: AnnotationFrame = {
      ...media(1, 1),
      surface: {
        kind: 'viewport',
        pageUrl: 'https://a.example/p?token=1#h',
        pageTitle: '',
        geometry: { bitmapW: 2880, bitmapH: 1724, cssRect },
        dpr: 2.2,
        scrollX: 0,
        scrollY: 0,
      },
    };
    expect(computeRenderedMediaRect(fullscreenLayout(frame, { w: 1309, h: 783 })!)).toEqual(cssRect);
    expect(defaultScopeKey(frame)).toBe('viewport:https://a.example/p');
  });
});

describe('inline layout', () => {
  const element = (rect: DOMRect, style: string) => {
    const el = document.body.appendChild(document.createElement('div'));
    el.style.cssText = style;
    el.getBoundingClientRect = () => rect;
    return el;
  };

  it('uses the box inside border and padding and returns null for zero-size elements', () => {
    const el = element(new DOMRect(100, 50, 232, 132), 'border:6px solid;padding:10px;object-fit:contain');
    const layout = inlineLayout(el, media(100, 100))!;
    expect(layout.contentBox).toEqual({ x: 116, y: 66, w: 200, h: 100 });
    expect(computeRenderedMediaRect(layout)).toEqual({ x: 166, y: 66, w: 100, h: 100 });

    expect(inlineLayout(element(new DOMRect(0, 0, 0, 0), ''), media(10, 10))).toBeNull();
    expect(inlineLayout(element(new DOMRect(0, 0, 20, 20), 'padding:10px'), media(1, 1))).toBeNull();
  });
});

it('clamps to the visible part of the image, not to the letterbox', () => {
  const layout = {
    contentBox: { x: 0, y: 0, w: 200, h: 100 },
    naturalW: 100,
    naturalH: 100,
    objectFit: 'contain' as const,
  };
  expect(clampToMedia({ x: -10, y: 999 }, layout)).toEqual({ x: 50, y: 100 });
});

describe('card placement', () => {
  const card = { w: 300, h: 60 };
  const view = { w: 1000, h: 700 };
  it('places card cleanly across desktop edges and narrow viewports', () => {
    const cases = [
      ['right', { x: 100, y: 100, w: 28, h: 28 }, view, { x: 138, y: 100 }],
      ['left at the right edge', { x: 900, y: 100, w: 28, h: 28 }, view, { x: 590, y: 100 }],
      ['inside at the bottom', { x: 100, y: 690, w: 28, h: 28 }, view, { x: 138, y: 628 }],
      ['below on narrow screens', { x: 170, y: 100, w: 28, h: 28 }, { w: 375, h: 700 }, { x: 34, y: 138 }],
      ['above when nothing fits below', { x: 170, y: 660, w: 28, h: 28 }, { w: 375, h: 700 }, { x: 34, y: 590 }],
    ] as const;
    for (const [label, anchor, viewport, expected] of cases) {
      expect(placeCard(anchor, card, viewport), label).toEqual(expected);
    }
  });
});

describe('payload access', () => {
  const jpeg = new Blob(['x'], { type: 'image/jpeg' });
  it('refuses unusable content and names export files by content type', () => {
    expect(() => imageOf({ kind: 'image', filename: 'a', image: { kind: 'url', url: 'u', reason: 'cors' } })).toThrow(
      'not readable',
    );
    expect(() => imageOf({ kind: 'text', text: '' })).toThrow('no image');
    expect(() => textOf({ kind: 'multipart', metadata: {}, files: [] })).toThrow('no text');
    expect(() =>
      pngOf({ kind: 'image', filename: 'a', image: { kind: 'blob', blob: jpeg, mime: 'image/jpeg', source: 'original-media' } }),
    ).toThrow('not a PNG');

    const now = new Date(2026, 0, 2, 3, 4, 5);
    expect(exportFilename('screenshot', 'image/jpeg', now)).toBe('pinmark-screenshot-20260102-030405.jpg');
    expect(exportFilename('annotated', '', now)).toBe('pinmark-annotated-20260102-030405.png');
  });
});

describe('scope key', () => {
  it('drops query and hash, and never shares images without an address', () => {
    expect(defaultScopeKey(media(1, 1, 'https://a.example/x.png?sig=1#z'))).toBe('media:https://a.example/x.png');
    expect(defaultScopeKey(media(1, 1, 'data:image/png;base64,AA'))).toBe('frame:f');
    expect(defaultScopeKey(media(1, 1))).toBe('frame:f');
  });
});
