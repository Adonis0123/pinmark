import type { AnnotationItem, AnnotationSession, CaptureResult, DomEnrichment } from '@ua/core';
import { addItem } from '@ua/core';
import { describe, expect, it, vi } from 'vitest';
import { hostWith, mediaSession, pinned } from '../test/helpers.js';
import type { DomHitPort } from './index.js';
import { createDomHybridEnricher } from './index.js';

const matched: DomEnrichment = {
  status: 'matched',
  capturedAt: 1,
  matches: [
    {
      tagName: 'button',
      cssSelector: '#buy',
      confidence: 'high',
      source: {
        framework: 'react',
        componentStack: ['Buy'],
        propKeys: ['variant'],
        safeProps: { variant: 'primary' },
      },
    },
  ],
};

const matchedTo: DomEnrichment = {
  status: 'matched',
  capturedAt: 1,
  matches: [
    {
      tagName: 'div',
      cssSelector: '#cart',
      confidence: 'high',
      source: { framework: 'react', componentStack: ['Cart'] },
    },
  ],
};

function port(withArrowEnds = false) {
  return {
    prepare: vi.fn(() => 'snapshot'),
    resolveAt: vi.fn(async () => matched),
    ...(withArrowEnds && {
      resolveArrowEnds: vi.fn(async () => ({ dom: matched, toDom: matchedTo })),
    }),
  } satisfies DomHitPort;
}

async function enrichSession(
  plugin: ReturnType<typeof createDomHybridEnricher>,
  initial: AnnotationSession,
  runtimeCapabilities?: CaptureResult['runtimeCapabilities'],
): Promise<AnnotationItem['enrichment']> {
  let session: AnnotationSession = initial;
  const host = await hostWith([plugin]);
  host.attachFrame(
    { frame: session.frames[0]!, ...(runtimeCapabilities && { runtimeCapabilities }) },
    { target: 'target' },
  );
  await host.enrichItem({
    itemId: session.items[0]!.id,
    getSession: () => session,
    commit: (next) => (session = next),
  });
  return session.items[0]!.enrichment;
}

const enrich = async (
  plugin: ReturnType<typeof createDomHybridEnricher>,
  runtimeCapabilities?: CaptureResult['runtimeCapabilities'],
): Promise<DomEnrichment | undefined> =>
  (await enrichSession(plugin, pinned(mediaSession()), runtimeCapabilities)).dom;

const arrowSession = () =>
  addItem(mediaSession(), {
    shape: { kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 80, y: 70 } },
    comment: 'Move button here',
  });

const sourceOf = (dom: DomEnrichment | undefined) =>
  dom?.status === 'matched' ? dom.matches[0]?.source : 'no match';

describe('dom-hybrid-enricher', () => {
  it('passes the prepared snapshot on and drops source data by default', async () => {
    const domHit = port();
    const dom = await enrich(createDomHybridEnricher({ domHit }));
    expect(domHit.prepare).toHaveBeenCalledWith('target');
    expect(domHit.resolveAt).toHaveBeenCalledWith(
      { kind: 'pin', pointPct: { x: 83, y: 84.9 } },
      { snapshot: 'snapshot', includeSource: false, signal: expect.any(AbortSignal) },
    );
    expect(dom).toMatchObject({ matches: [{ cssSelector: '#buy' }] });
    expect(sourceOf(dom)).toBeUndefined();
  });

  it('keeps dev source data when sourceLocation is on, while stripping prod prop hints unless opted in', async () => {
    const domHit = port();
    const dom = await enrich(createDomHybridEnricher({ domHit, config: { sourceLocation: true } }));
    expect(domHit.resolveAt).toHaveBeenCalledWith(
      { kind: 'pin', pointPct: { x: 83, y: 84.9 } },
      { snapshot: 'snapshot', includeSource: true, signal: expect.any(AbortSignal) },
    );
    expect(sourceOf(dom)).toEqual({ framework: 'react', componentStack: ['Buy'] });
  });

  it('forwards allowProdReact and keeps prodComponentHints when enabled', async () => {
    const domHit = port();
    const dom = await enrich(
      createDomHybridEnricher({ domHit, config: { prodComponentHints: true } }),
    );
    expect(domHit.resolveAt).toHaveBeenCalledWith(
      { kind: 'pin', pointPct: { x: 83, y: 84.9 } },
      {
        snapshot: 'snapshot',
        includeSource: true,
        allowProdReact: true,
        signal: expect.any(AbortSignal),
      },
    );
    expect(sourceOf(dom)).toEqual({
      framework: 'react',
      componentStack: ['Buy'],
      propKeys: ['variant'],
      safeProps: { variant: 'primary' },
    });
  });

  it('asks the other context first when the frame offers it', async () => {
    const domHit = port();
    const resolveDomAt = vi.fn(async (): Promise<DomEnrichment> => ({ status: 'detached' }));
    const dom = await enrich(createDomHybridEnricher({ domHit }), { resolveDomAt });
    expect(dom).toEqual({ status: 'detached' });
    expect(domHit.resolveAt).not.toHaveBeenCalled();
  });

  it('resolves both dom (fromPct) and toDom (toPct) for arrow shapes via runtimeCapabilities', async () => {
    const domHit = port(true);
    const resolveDomAt = vi.fn(async (shape): Promise<DomEnrichment> => {
      if (shape.kind === 'pin' && shape.pointPct.x === 10) return matched;
      return matchedTo;
    });
    const enrichment = await enrichSession(
      createDomHybridEnricher({ domHit, config: { sourceLocation: true } }),
      arrowSession(),
      { resolveDomAt },
    );
    expect(resolveDomAt).toHaveBeenNthCalledWith(
      1,
      { kind: 'pin', pointPct: { x: 10, y: 20 } },
      expect.any(AbortSignal),
    );
    expect(resolveDomAt).toHaveBeenNthCalledWith(
      2,
      { kind: 'pin', pointPct: { x: 80, y: 70 } },
      expect.any(AbortSignal),
    );
    expect(enrichment.dom).toMatchObject({ matches: [{ cssSelector: '#buy' }] });
    expect(enrichment.toDom).toMatchObject({ matches: [{ cssSelector: '#cart' }] });
    expect(sourceOf(enrichment.dom)).toEqual({ framework: 'react', componentStack: ['Buy'] });
    expect(sourceOf(enrichment.toDom)).toEqual({ framework: 'react', componentStack: ['Cart'] });
    expect(domHit.resolveArrowEnds).not.toHaveBeenCalled();
  });

  it('uses domHit.resolveArrowEnds when available and falls back to dual resolveAt otherwise', async () => {
    const fastPort = port(true);
    const fast = await enrichSession(
      createDomHybridEnricher({ domHit: fastPort, config: { prodComponentHints: true } }),
      arrowSession(),
    );
    expect(fastPort.resolveArrowEnds).toHaveBeenCalledWith(
      { kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 80, y: 70 } },
      {
        snapshot: 'snapshot',
        includeSource: true,
        allowProdReact: true,
        signal: expect.any(AbortSignal),
      },
    );
    expect(fast.dom).toMatchObject({ matches: [{ cssSelector: '#buy' }] });
    expect(fast.toDom).toMatchObject({ matches: [{ cssSelector: '#cart' }] });

    const basicPort = port(false);
    basicPort.resolveAt
      .mockResolvedValueOnce(matched)
      .mockResolvedValueOnce(matchedTo);
    const fallback = await enrichSession(createDomHybridEnricher({ domHit: basicPort }), arrowSession());
    expect(basicPort.resolveAt).toHaveBeenCalledTimes(2);
    expect(fallback.dom).toMatchObject({ matches: [{ cssSelector: '#buy' }] });
    expect(fallback.toDom).toMatchObject({ matches: [{ cssSelector: '#cart' }] });
    expect(sourceOf(fallback.dom)).toBeUndefined();
    expect(sourceOf(fallback.toDom)).toBeUndefined();
  });

  it('says so when there is no DOM access', async () => {
    expect(await enrich(createDomHybridEnricher())).toMatchObject({ status: 'unavailable' });
    const arrow = await enrichSession(createDomHybridEnricher(), arrowSession());
    expect(arrow.dom).toMatchObject({ status: 'unavailable' });
    expect(arrow.toDom).toMatchObject({ status: 'unavailable' });
  });
});
