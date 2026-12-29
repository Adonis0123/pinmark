import type { SnapdomFn } from '@ua/browser';
import type { HostKind } from '@ua/core';
import { createPluginHost } from '@ua/core';
import { describe, expect, it, vi } from 'vitest';
import type { BuiltinPorts, SessionStorePort } from './index.js';
import { createPlugins, defaultPlugins, PLUGIN_CATALOG } from './index.js';

const store: SessionStorePort = {
  saveDraft: vi.fn(async () => undefined),
  loadDraft: vi.fn(async () => null),
  clearDraft: vi.fn(async () => undefined),
  pushHistory: vi.fn(async () => undefined),
  listHistory: vi.fn(async () => []),
  purgeExpired: vi.fn(async () => 3),
};
const dummySnapdom: SnapdomFn = vi.fn(async () => new Blob([new Uint8Array([1])]));
const ports: BuiltinPorts = { sessionStore: store, snapdom: dummySnapdom };

describe('catalog', () => {
  it('matches the agreed kinds, hosts, ready statuses, and capture precedence', () => {
    const both = ['sdk', 'extension'];
    expect(
      PLUGIN_CATALOG.map((p) => [p.id, p.kind, p.defaultEnabled, p.status, [...p.supports]]),
    ).toEqual([
      ['media-element', 'capture', true, 'ready', both],
      ['dom-hybrid-enricher', 'enricher', true, 'ready', both],
      ['env-context', 'enricher', true, 'ready', both],
      ['indexeddb-history', 'storage', false, 'ready', both],
      ['memory-only', 'storage', true, 'ready', both],
      ['image-edit-prompt', 'output', true, 'ready', both],
      ['ai-clipboard-som', 'output', true, 'ready', both],
      ['screenshot-export', 'output', true, 'ready', both],
      ['json-export', 'output', true, 'ready', both],
      ['webhook-multipart', 'output', false, 'ready', both],
      ['console-errors', 'enricher', false, 'ready', both],
      ['failed-requests', 'enricher', false, 'ready', both],
      ['page-screenshot-snapdom', 'capture', false, 'ready', ['sdk']],
      ['page-screenshot-display-media', 'capture', true, 'ready', ['sdk']],
    ]);

    const snapIndex = PLUGIN_CATALOG.findIndex((p) => p.id === 'page-screenshot-snapdom');
    const displayIndex = PLUGIN_CATALOG.findIndex((p) => p.id === 'page-screenshot-display-media');
    expect(snapIndex).toBeGreaterThanOrEqual(0);
    expect(snapIndex).toBeLessThan(displayIndex);
  });

  it('has unique ids that equal the ids of the created plugins', () => {
    const config = { url: 'https://hooks.example.com/x' };
    const context = { ports, config, pixels: { resolve: async (a: never) => a } };
    const ids = PLUGIN_CATALOG.map((entry) => entry.create(context)?.id);
    expect(ids).toEqual(PLUGIN_CATALOG.map((entry) => entry.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('declares network access for the webhook and dom+image capabilities for page captures', () => {
    const webhook = PLUGIN_CATALOG.find((p) => p.id === 'webhook-multipart');
    expect(webhook?.capabilities).toContain('network');

    const displayMedia = PLUGIN_CATALOG.find((p) => p.id === 'page-screenshot-display-media');
    expect(displayMedia?.capabilities).toEqual(['read:clean-image', 'read:dom']);

    const snapdom = PLUGIN_CATALOG.find((p) => p.id === 'page-screenshot-snapdom');
    expect(snapdom?.capabilities).toEqual(['read:dom', 'read:clean-image']);
  });
});

describe.each<HostKind>(['sdk', 'extension'])('defaultPlugins(%s)', (host) => {
  it('passes core registration and setup without patching console or fetch', async () => {
    const before = [console.error, globalThis.fetch];
    const plugins = defaultPlugins(host);
    const { ready, failed } = await createPluginHost({ host, plugins }).setup();
    expect(failed).toEqual([]);
    expect(ready).toEqual([
      'media-element',
      'dom-hybrid-enricher',
      'env-context',
      'memory-only',
      'image-edit-prompt',
      'ai-clipboard-som',
      'screenshot-export',
      'json-export',
      ...(host === 'sdk' ? ['page-screenshot-display-media'] : []),
    ]);
    expect([console.error, globalThis.fetch]).toEqual(before);
  });
});

describe('createPlugins', () => {
  it('makes the history store the active one once it is switched on', async () => {
    const { plugins } = createPlugins('extension', ports, {
      'indexeddb-history': { enabled: true },
    });
    const host = createPluginHost({ host: 'extension', plugins });
    await host.setup();
    expect(await host.purgeExpired()).toBe(3);
  });

  it('reports missing ports and invalid configs', () => {
    const { plugins, skipped } = createPlugins('sdk', {}, {
      'indexeddb-history': { enabled: true },
      'page-screenshot-snapdom': { enabled: true },
      'webhook-multipart': { enabled: true, config: { url: 'ftp://x' } },
      'console-errors': { enabled: true, config: { windowMs: 100 } },
      'failed-requests': { enabled: true, config: { maxEntries: 99 } },
      'memory-only': { enabled: false },
      unknown: { enabled: true },
    });
    expect(skipped).toEqual([
      { id: 'indexeddb-history', reason: 'missing-port' },
      { id: 'webhook-multipart', reason: 'invalid-config' },
      { id: 'console-errors', reason: 'invalid-config' },
      { id: 'failed-requests', reason: 'invalid-config' },
      { id: 'page-screenshot-snapdom', reason: 'missing-port' },
    ]);
    expect(plugins.map((p) => p.id)).toContain('memory-only');
  });

  it('can switch default plugins off and opt-in diagnostic plugins on', async () => {
    const consoleCollector = { start: vi.fn(), stop: vi.fn(), query: vi.fn(() => []), clear: vi.fn() };
    const requestCollector = { start: vi.fn(), stop: vi.fn(), query: vi.fn(() => []), clear: vi.fn() };
    const { plugins, skipped } = createPlugins(
      'sdk',
      { consoleCollector, requestCollector, snapdom: dummySnapdom },
      {
        'env-context': { enabled: false },
        'console-errors': { enabled: true },
        'failed-requests': { enabled: true },
        'page-screenshot-snapdom': { enabled: true },
      },
    );
    expect(skipped).toEqual([]);
    const ids = plugins.map((p) => p.id);
    expect(ids).not.toContain('env-context');
    expect(ids).toContain('console-errors');
    expect(ids).toContain('failed-requests');
    expect(ids.indexOf('page-screenshot-snapdom')).toBeLessThan(
      ids.indexOf('page-screenshot-display-media'),
    );

    const host = createPluginHost({ host: 'sdk', plugins });
    const { failed } = await host.setup();
    expect(failed).toEqual([]);
    expect(consoleCollector.start).toHaveBeenCalledTimes(1);
    expect(requestCollector.start).toHaveBeenCalledTimes(1);
    await host.dispose();
    expect(consoleCollector.stop).toHaveBeenCalledTimes(1);
    expect(requestCollector.stop).toHaveBeenCalledTimes(1);
  });
});
