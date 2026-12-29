import type { AnnotationFrame, AnnotationItem } from '@ua/core';
import { addItem, createSession } from '@ua/core';
import { describe, expect, it } from 'vitest';
import { rebase } from './stored-session.js';

/** The layer filters again when it mounts, so what this package does on its own shows only here. */
describe('rebase', () => {
  const picture = 'https://a.example/x.png';
  const frame = (id: string): AnnotationFrame => ({
    id,
    surface: { kind: 'media', mediaType: 'image', naturalW: 8, naturalH: 6, srcUrl: picture },
    asset: { kind: 'url', url: picture, reason: 'cors' },
    redactionMasks: [],
  });
  const source = { framework: 'react' as const, componentStack: ['App'] };
  const match = { tagName: 'img', cssSelector: '#a', confidence: 'high' as const };
  const enrichment: AnnotationItem['enrichment'] = {
    dom: { status: 'matched', capturedAt: 1, matches: [{ ...match, source }] },
    cropAsset: { kind: 'blob', blob: new Blob(['x']), mime: 'image/png' },
    extras: { 'env-context': { title: 'old' }, mine: { a: 1 } },
  };
  const session = addItem(createSession({ scopeKey: 'k', frame: frame('old') }), {
    shape: { kind: 'pin', pointPct: { x: 1, y: 2 } },
    comment: 'hi',
  });
  const draft = {
    ...session,
    environment: { title: 'old' } as NonNullable<typeof session.environment>,
    items: session.items.map((item) => ({ ...item, enrichment })),
  };

  it.each<[string[], boolean, AnnotationItem['enrichment']]>([
    [[], true, {}],
    [['env-context'], true, { extras: { 'env-context': { title: 'old' } } }],
    [['mine'], false, { extras: { mine: { a: 1 } } }],
    [['reader'], false, { dom: { status: 'matched', capturedAt: 1, matches: [match] } }],
    [['reader'], true, { dom: enrichment.dom! }],
  ])('with %j running and source files %s', (ids, sourceLocation, expected) => {
    const enrichers = ids.map((id) => ({
      id,
      ...(id === 'reader' && { capabilities: ['read:dom' as const] }),
    }));
    const next = rebase(draft, frame('new'), { picture, enrichers, sourceLocation })!;
    expect(next).not.toHaveProperty('environment');
    expect(next.items.map((item) => item.enrichment)).toEqual([expected]);
    expect(next.items[0]).toMatchObject({ comment: 'hi', frameId: 'new' });
  });

  it('preserves and source-filters arrow toDom alongside dom', () => {
    const arrowSession = addItem(createSession({ scopeKey: 'k', frame: frame('old') }), {
      shape: { kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 60, y: 70 }, bend: 12 },
      comment: 'move here',
    });
    const toMatch = { tagName: 'button', cssSelector: '#target', confidence: 'high' as const };
    const arrowDraft = {
      ...arrowSession,
      items: arrowSession.items.map((item) => ({
        ...item,
        enrichment: {
          dom: { status: 'matched' as const, capturedAt: 1, matches: [{ ...match, source }] },
          toDom: { status: 'matched' as const, capturedAt: 1, matches: [{ ...toMatch, source }] },
        },
      })),
    };
    const reader = [{ id: 'reader', capabilities: ['read:dom' as const] }];
    const stripped = rebase(arrowDraft, frame('new'), {
      picture,
      enrichers: reader,
      sourceLocation: false,
    })!;
    expect(stripped.items[0]!.enrichment).toEqual({
      dom: { status: 'matched', capturedAt: 1, matches: [match] },
      toDom: { status: 'matched', capturedAt: 1, matches: [toMatch] },
    });
    const kept = rebase(arrowDraft, frame('new'), {
      picture,
      enrichers: reader,
      sourceLocation: true,
    })!;
    expect(kept.items[0]!.enrichment.toDom).toEqual({
      status: 'matched',
      capturedAt: 1,
      matches: [{ ...toMatch, source }],
    });
    const dropped = rebase(arrowDraft, frame('new'), {
      picture,
      enrichers: [],
      sourceLocation: true,
    })!;
    expect(dropped.items[0]!.enrichment).toEqual({});
  });
});
