import { MAX_ATTRIBUTE, MAX_TEXT } from '@ua/browser';
import type { DomEnrichment } from '@ua/core';
import { describe, expect, it } from 'vitest';
import { PAGE_REPORT, UNCHECKED } from '../../test/fake-chrome.js';
import {
  isCanvasRequest,
  isClaimReply,
  isDomEnrichment,
  isPageReport,
  isPageRequest,
  isRecheckReply,
  MAX_UNINSPECTABLE_RECTS,
  MAX_URL,
} from './messages.js';

const captureId = '0b8f8a52-6f0e-4d0e-9a43-0f1a2b3c4d5e';
const pin = { kind: 'pin', pointPct: { x: 0, y: 100 } };
const box = { kind: 'box', bboxPct: { x: 0, y: 0, w: 100, h: 100 } };

describe('canvas requests', () => {
  it.each([
    { type: 'claim-capture', captureId },
    { type: 'close-canvas', captureId },
    { type: 'resolve-dom', captureId, shape: pin },
    { type: 'resolve-dom', captureId, shape: box },
    { type: 'fetch-image', captureId, url: 'x'.repeat(MAX_URL) },
  ])('accepts $type', (message) => {
    expect(isCanvasRequest(message)).toBe(true);
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a string', 'claim-capture'],
    ['an array', [{ type: 'claim-capture', captureId }]],
    ['a missing field', { type: 'claim-capture' }],
    ['an extra field', { type: 'claim-capture', captureId, blob: {} }],
    ['an unknown type', { type: 'capture', captureId }],
    ['a wrong field type', { type: 'claim-capture', captureId: 7 }],
    ['an id of another form', { type: 'claim-capture', captureId: '../x' }],
    ['an endless id', { type: 'claim-capture', captureId: captureId.repeat(1000) }],
    ['an empty url', { type: 'fetch-image', captureId, url: '' }],
    ['an endless url', { type: 'fetch-image', captureId, url: 'x'.repeat(MAX_URL + 1) }],
    ['a point outside', { type: 'resolve-dom', captureId, shape: { kind: 'pin', pointPct: { x: 101, y: 0 } } }],
    ['NaN', { type: 'resolve-dom', captureId, shape: { kind: 'pin', pointPct: { x: NaN, y: 0 } } }],
    ['a box past the edge', { type: 'resolve-dom', captureId, shape: { kind: 'box', bboxPct: { x: 60, y: 0, w: 50, h: 1 } } }],
    ['a mixed shape', { type: 'resolve-dom', captureId, shape: { ...pin, ...box } }],
  ])('rejects %s', (_name, message) => {
    expect(isCanvasRequest(message)).toBe(false);
  });
});

describe('page requests', () => {
  it('needs the exact fields', () => {
    const message = { type: 'resolve-dom-at', captureId, shape: pin };
    expect(isPageRequest(message)).toBe(true);
    expect(isPageRequest({ ...message, sourceMark: captureId })).toBe(true);
    expect(isPageRequest({ ...message, sourceMark: 'click' })).toBe(false);
    expect(isPageRequest({ type: 'show-notice', code: 'pinch-zoom' })).toBe(true);
    expect(isPageRequest({ type: 'show-notice', code: '<b>hi</b>' })).toBe(false);
  });
});

describe('page data', () => {
  const match = { tagName: 'a', cssSelector: 'a', confidence: 'high' as const };
  const dom = (extra: object): unknown => ({
    status: 'matched',
    capturedAt: 1,
    matches: [{ ...match, ...extra }],
  });

  it('accepts every status and survives JSON', () => {
    const full: DomEnrichment[] = [
      {
        status: 'matched',
        capturedAt: 1,
        matches: [
          {
            ...match,
            testId: 't'.repeat(MAX_ATTRIBUTE),
            role: 'r'.repeat(MAX_ATTRIBUTE),
            ariaLabel: 'l'.repeat(MAX_ATTRIBUTE),
            textSnippet: '字'.repeat(MAX_TEXT),
            computedStyles: { color: 'red' },
            source: { framework: 'vue', relativeFilePath: 'src/a.vue', line: 1, column: 0, componentStack: ['A'] },
          },
        ],
      },
      { status: 'matched', capturedAt: 0, matches: [] },
      { status: 'cross_origin_iframe', iframeHost: 'a.example' },
      { status: 'detached' },
      { status: 'unavailable', reason: 'r' },
    ];
    for (const value of full) expect(isDomEnrichment(JSON.parse(JSON.stringify(value)))).toBe(true);
  });

  it.each([
    ['too much text', dom({ textSnippet: 'x'.repeat(121) })],
    ['an endless selector', dom({ cssSelector: 'x'.repeat(2001) })],
    ['an extra field', dom({ innerHTML: '<b>' })],
    ['too many styles', dom({ computedStyles: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`p${i}`, '1'])) })],
    ['too many matches', { status: 'matched', capturedAt: 1, matches: Array.from({ length: 11 }, () => match) }],
    ['fields of another status', { status: 'detached', iframeHost: 'x' }],
  ])('rejects %s', (_name, value) => {
    expect(isDomEnrichment(value)).toBe(false);
  });

  it.each([
    ['no size', { metrics: { ...PAGE_REPORT.metrics, viewport: { w: 0, h: 10 } } }],
    ['an endless title', { metrics: { ...PAGE_REPORT.metrics, pageTitle: 'x'.repeat(1025) } }],
    ['too many areas', { sensitiveRects: Array(201).fill({ x: 0, y: 0, w: 1, h: 1 }) }],
    ['a broken area', { sensitiveRects: [{ x: 0, y: 0, w: 101, h: 1 }] }],
    ['a broken environment', { environment: { ...PAGE_REPORT.environment, dpr: '2' } }],
  ])('rejects a report with %s', (_name, change) => {
    expect(isPageReport(PAGE_REPORT)).toBe(true);
    expect(isPageReport({ ...PAGE_REPORT, ...change })).toBe(false);
  });

  describe('areas that could not be checked', () => {
    const [area] = UNCHECKED;
    const { viewport, ...page } = PAGE_REPORT.metrics;
    const geometry = { bitmapW: 2, bitmapH: 2, cssRect: { x: 0, y: 0, ...viewport } };
    const surface = { kind: 'viewport', ...page, geometry };
    const messages = [
      ['recheck', isRecheckReply, { ok: true, sensitiveRects: [] }],
      ['claim', isClaimReply, { ok: true, surface, sensitiveRects: [] }],
    ] as const;

    describe.each(messages)('in a %s reply', (_name, guard, reply) => {
      it.each([
        ['no list', {}],
        ['an empty list', { uninspectableRects: [] }],
        ['the edges', { uninspectableRects: [{ x: 0, y: 0, w: 100, h: 100 }] }],
        ['a full list', { uninspectableRects: Array(MAX_UNINSPECTABLE_RECTS).fill(area) }],
      ])('may be %s', (_case, extra) => {
        expect(guard({ ...reply, ...extra })).toBe(true);
      });

      it.each([
        ['too long', Array(MAX_UNINSPECTABLE_RECTS + 1).fill(area)],
        ['NaN', [{ ...area, x: NaN }]],
        ['infinite', [{ ...area, w: Infinity }]],
        ['negative', [{ ...area, y: -1 }]],
        ['above 100', [{ ...area, h: 101 }]],
        ['past the edge', [{ x: 60, y: 0, w: 50, h: 1 }]],
        ['given an extra key', [{ ...area, html: '<b>' }]],
        ['short of a key', [{ x: 0, y: 0, w: 1 }]],
        ['text', [{ ...area, x: '1' }]],
        ['no array', { 0: area, length: 1 }],
        ['null', null],
      ])('must not be %s', (_case, uninspectableRects) => {
        expect(guard({ ...reply, uninspectableRects })).toBe(false);
      });
    });
  });

  it('checks claim replies as well', () => {
    expect(isClaimReply({ ok: true })).toBe(false);
    expect(isClaimReply({ ok: false, error: 'claim-rejected' })).toBe(false);
  });
});
