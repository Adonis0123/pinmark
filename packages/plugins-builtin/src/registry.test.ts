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
const ports: BuiltinPorts = { sessionStore: store };

describe('catalog', () => {
  it('matches the agreed kinds, hosts and default switches', () => {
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
      ['webhook-multipart', 'output', false, 'ready', both],
      ['console-errors', 'enricher', false, 'reserved', both],
      ['failed-requests', 'enricher', false, 'reserved', both],
      ['page-screenshot-snapdom', 'capture', false, 'reserved', ['sdk']],
      ['page-screenshot-display-media', 'capture', false, 'reserved', ['sdk']],
    ]);
  });

  it('has unique ids that equal the ids of the created plugins', () => {
    const config = { url: 'https://hooks.example.com/x' };
    const context = { ports, config, pixels: { resolve: async (a: never) => a } };
    const ids = PLUGIN_CATALOG.map((entry) => entry.create(context)?.id);
    expect(ids).toEqual(PLUGIN_CATALOG.map((entry) => entry.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('declares network access for the webhook', () => {
    const webhook = PLUGIN_CATALOG.find((p) => p.id === 'webhook-multipart');
    expect(webhook?.capabilities).toContain('network');
  });
});

describe.each<HostKind>(['sdk', 'extension'])('defaultPlugins(%s)', (host) => {
  it('passes core registration and setup', async () => {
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
    ]);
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

  it('reports what it leaves out', () => {
    const { plugins, skipped } = createPlugins('sdk', {}, {
      'indexeddb-history': { enabled: true },
      'webhook-multipart': { enabled: true, config: { url: 'ftp://x' } },
      'console-errors': { enabled: true },
      'memory-only': { enabled: false },
      unknown: { enabled: true },
    });
    expect(skipped).toEqual([
      { id: 'indexeddb-history', reason: 'missing-port' },
      { id: 'webhook-multipart', reason: 'invalid-config' },
      { id: 'console-errors', reason: 'reserved' },
    ]);
    expect(plugins.map((p) => p.id)).toContain('memory-only');
  });

  it('can switch a default plugin off', () => {
    const { plugins } = createPlugins('sdk', {}, { 'env-context': { enabled: false } });
    expect(plugins.map((p) => p.id)).not.toContain('env-context');
  });
});

describe('reserved slots', () => {
  it('fail setup and leave console and fetch alone', async () => {
    const before = [console.error, globalThis.fetch];
    const plugins = PLUGIN_CATALOG.filter((p) => p.status === 'reserved').flatMap(
      (p) => p.create({ ports, config: {}, pixels: { resolve: async (a) => a } }) ?? [],
    );
    expect(plugins).toHaveLength(4);
    const { ready, failed } = await createPluginHost({ host: 'sdk', plugins }).setup();
    expect(ready).toEqual([]);
    expect(failed.map((e) => String(e.cause))).toEqual(
      plugins.map((p) => `PluginError: Plugin "${p.id}" is not implemented yet`),
    );
    expect([console.error, globalThis.fetch]).toEqual(before);
  });
});
