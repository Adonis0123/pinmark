// @vitest-environment happy-dom
import type { DiagnosticCollector } from '@ua/browser';
import type { AnnotationSession } from '@ua/core';
import { addItem } from '@ua/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeClipboard, hostWith, mediaSession } from '../test/helpers.js';
import type { ConsoleErrorEntry, FailedRequestEntry } from './index.js';
import {
  consoleErrorsMeta,
  createConsoleErrorsEnricher,
  createFailedRequestsEnricher,
  createJsonExport,
  createPlugins,
  failedRequestsMeta,
} from './index.js';

function fakeCollector<T extends { at: number }>(initial: T[] = []) {
  const entries = [...initial];
  const collector: DiagnosticCollector<T> = {
    start: vi.fn(),
    stop: vi.fn(),
    query: vi.fn(({ since, until, limit } = {}) => {
      const matched = entries.filter(
        (entry) =>
          (since === undefined || entry.at >= since) &&
          (until === undefined || entry.at <= until),
      );
      return limit !== undefined ? matched.slice(-limit) : matched;
    }),
    clear: vi.fn(() => {
      entries.length = 0;
    }),
  };
  return { collector, entries };
}

async function enrichAt(
  plugin: ReturnType<typeof createConsoleErrorsEnricher>,
  createdAt: number,
): Promise<AnnotationSession> {
  let session = addItem(
    mediaSession(),
    { shape: { kind: 'pin', pointPct: { x: 10, y: 20 } }, comment: 'Broken flow' },
    { now: () => createdAt },
  );
  const host = await hostWith([plugin]);
  await host.enrichItem({
    itemId: session.items[0]!.id,
    getSession: () => session,
    commit: (next) => {
      session = next;
    },
  });
  await host.dispose();
  return session;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('console-errors enricher', () => {
  it('matches catalog metadata and config schema bounds', () => {
    expect(consoleErrorsMeta).toMatchObject({
      id: 'console-errors',
      kind: 'enricher',
      supports: ['sdk', 'extension'],
      capabilities: ['read:dom'],
      defaultEnabled: false,
      status: 'ready',
    });

    const invalidLow = createPlugins('sdk', {}, {
      'console-errors': { enabled: true, config: { windowMs: 500 } },
    });
    expect(invalidLow.skipped).toContainEqual({ id: 'console-errors', reason: 'invalid-config' });

    const invalidMax = createPlugins('sdk', {}, {
      'console-errors': { enabled: true, config: { maxEntries: 51 } },
    });
    expect(invalidMax.skipped).toContainEqual({ id: 'console-errors', reason: 'invalid-config' });
  });

  it('starts collector on setup, stops on dispose, and correlates entries within [createdAt - windowMs, createdAt]', async () => {
    const { collector } = fakeCollector<ConsoleErrorEntry>([
      { level: 'error', message: 'too old', at: 50_000 },
      { level: 'warn', message: 'boundary start', at: 70_000 },
      { level: 'error', message: 'first recent', at: 85_000 },
      { level: 'error', message: 'second recent', at: 95_000, source: 'app.js:12:4' },
      { level: 'error', message: 'after annotation', at: 100_001 },
    ]);

    const plugin = createConsoleErrorsEnricher({
      collector,
      config: { windowMs: 30_000, maxEntries: 2 },
    });
    expect(collector.start).not.toHaveBeenCalled();

    const session = await enrichAt(plugin, 100_000);
    expect(collector.start).toHaveBeenCalledTimes(1);
    expect(collector.stop).toHaveBeenCalledTimes(1);
    expect(session.items[0]?.enrichment.extras).toEqual({
      'console-errors': {
        entries: [
          { level: 'error', message: 'first recent', at: 85_000 },
          { level: 'error', message: 'second recent', at: 95_000, source: 'app.js:12:4' },
        ],
      },
    });
  });

  it('omits extras bucket when no console entries match the time window', async () => {
    const { collector } = fakeCollector<ConsoleErrorEntry>([
      { level: 'error', message: 'stale', at: 1_000 },
    ]);
    const session = await enrichAt(
      createConsoleErrorsEnricher({ collector, config: { windowMs: 5_000 } }),
      50_000,
    );
    expect(session.items[0]?.enrichment.extras).toBeUndefined();
  });

  it('creates a real browser collector lazily on setup and restores console on dispose', async () => {
    let clock = 10_000;
    const origError = window.console.error;
    const origWarn = window.console.warn;
    const spyError = vi.fn();
    const spyWarn = vi.fn();
    window.console.error = spyError;
    window.console.warn = spyWarn;

    try {
      const plugin = createConsoleErrorsEnricher({ target: window, now: () => clock });
      // Creating the plugin must not patch console yet.
      expect(window.console.error).toBe(spyError);

      const host = await hostWith([plugin]);
      expect(window.console.error).not.toBe(spyError);

      clock = 15_000;
      window.console.error('Boom', { code: 500 });
      clock = 16_000;
      window.console.warn('Slow render');

      let session = addItem(
        mediaSession(),
        { shape: { kind: 'pin', pointPct: { x: 20, y: 20 } }, comment: 'Check error' },
        { now: () => 20_000 },
      );
      await host.enrichItem({
        itemId: session.items[0]!.id,
        getSession: () => session,
        commit: (next) => {
          session = next;
        },
      });
      expect(session.items[0]?.enrichment.extras?.['console-errors']).toEqual({
        entries: [
          { level: 'error', message: 'Boom {"code":500}', at: 15_000 },
          { level: 'warn', message: 'Slow render', at: 16_000 },
        ],
      });

      await host.dispose();
      expect(window.console.error).toBe(spyError);
      expect(window.console.warn).toBe(spyWarn);
    } finally {
      window.console.error = origError;
      window.console.warn = origWarn;
    }
  });
});

describe('failed-requests enricher', () => {
  it('matches catalog metadata and config schema bounds', () => {
    expect(failedRequestsMeta).toMatchObject({
      id: 'failed-requests',
      kind: 'enricher',
      supports: ['sdk', 'extension'],
      capabilities: ['read:dom'],
      defaultEnabled: false,
      status: 'ready',
    });

    const invalidHigh = createPlugins('sdk', {}, {
      'failed-requests': { enabled: true, config: { windowMs: 200_000 } },
    });
    expect(invalidHigh.skipped).toContainEqual({
      id: 'failed-requests',
      reason: 'invalid-config',
    });
  });

  it('starts collector on setup, stops on dispose, and correlates failed requests by window & maxEntries', async () => {
    const { collector } = fakeCollector<FailedRequestEntry>([
      { method: 'GET', url: 'https://api.example.com/old', status: 500, at: 10_000 },
      { method: 'POST', url: 'https://api.example.com/pay?token=secret123', status: 502, at: 80_000 },
      { method: 'GET', url: 'https://api.example.com/down', status: 0, at: 95_000 },
      { method: 'GET', url: 'https://api.example.com/later', status: 404, at: 105_000 },
    ]);

    const plugin = createFailedRequestsEnricher({
      collector,
      config: { windowMs: 30_000, maxEntries: 10 },
    });
    expect(collector.start).not.toHaveBeenCalled();

    const session = await enrichAt(plugin, 100_000);
    expect(collector.start).toHaveBeenCalledTimes(1);
    expect(collector.stop).toHaveBeenCalledTimes(1);
    expect(session.items[0]?.enrichment.extras).toEqual({
      'failed-requests': {
        entries: [
          {
            method: 'POST',
            url: 'https://api.example.com/pay?token=secret123',
            status: 502,
            at: 80_000,
          },
          { method: 'GET', url: 'https://api.example.com/down', status: 0, at: 95_000 },
        ],
      },
    });

    // Outgoing export redacts secrets inside failed-request URLs.
    const jsonHost = await hostWith([createJsonExport({ clipboard: fakeClipboard() })]);
    const prepared = await jsonHost.prepareOutput('json-export', session);
    expect(JSON.stringify(prepared.payload)).not.toContain('secret123');
    expect(JSON.stringify(prepared.payload)).toContain('https://api.example.com/pay?token=REDACTED');
  });

  it('creates a real request collector on setup and restores fetch on dispose', async () => {
    let clock = 20_000;
    const origFetch = window.fetch;
    const stubFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/fail')) return new Response('err', { status: 503 });
      throw new TypeError('NetworkError');
    });
    window.fetch = stubFetch;

    try {
      const plugin = createFailedRequestsEnricher({ target: window, now: () => clock });
      expect(window.fetch).toBe(stubFetch);

      const host = await hostWith([plugin]);
      expect(window.fetch).not.toBe(stubFetch);

      clock = 25_000;
      await window.fetch('https://api.example.com/fail', { method: 'POST' });
      clock = 26_000;
      await expect(window.fetch('https://api.example.com/offline')).rejects.toThrow();

      let session = addItem(
        mediaSession(),
        { shape: { kind: 'pin', pointPct: { x: 50, y: 50 } }, comment: 'API failed' },
        { now: () => 30_000 },
      );
      await host.enrichItem({
        itemId: session.items[0]!.id,
        getSession: () => session,
        commit: (next) => {
          session = next;
        },
      });

      expect(session.items[0]?.enrichment.extras?.['failed-requests']).toEqual({
        entries: [
          { method: 'POST', url: 'https://api.example.com/fail', status: 503, at: 25_000 },
          { method: 'GET', url: 'https://api.example.com/offline', status: 0, at: 26_000 },
        ],
      });

      await host.dispose();
      expect(window.fetch).toBe(stubFetch);
    } finally {
      window.fetch = origFetch;
    }
  });
});
