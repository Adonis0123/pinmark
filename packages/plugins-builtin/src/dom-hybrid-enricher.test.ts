import type { AnnotationSession, CaptureResult, DomEnrichment } from '@ua/core';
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
      source: { framework: 'react', componentStack: ['Buy'] },
    },
  ],
};

function port() {
  return {
    prepare: vi.fn(() => 'snapshot'),
    resolveAt: vi.fn(async () => matched),
  } satisfies DomHitPort;
}

async function enrich(
  plugin: ReturnType<typeof createDomHybridEnricher>,
  runtimeCapabilities?: CaptureResult['runtimeCapabilities'],
): Promise<DomEnrichment | undefined> {
  let session: AnnotationSession = pinned(mediaSession());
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
  return session.items[0]?.enrichment.dom;
}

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

  it('keeps source data when switched on', async () => {
    const domHit = port();
    const dom = await enrich(createDomHybridEnricher({ domHit, config: { sourceLocation: true } }));
    expect(sourceOf(dom)).toEqual({ framework: 'react', componentStack: ['Buy'] });
  });

  it('asks the other context first when the frame offers it', async () => {
    const domHit = port();
    const resolveDomAt = vi.fn(async (): Promise<DomEnrichment> => ({ status: 'detached' }));
    const dom = await enrich(createDomHybridEnricher({ domHit }), { resolveDomAt });
    expect(dom).toEqual({ status: 'detached' });
    expect(domHit.resolveAt).not.toHaveBeenCalled();
  });

  it('says so when there is no DOM access', async () => {
    expect(await enrich(createDomHybridEnricher())).toMatchObject({ status: 'unavailable' });
  });
});
