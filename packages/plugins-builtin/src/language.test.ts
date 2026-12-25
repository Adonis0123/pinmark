// @vitest-environment happy-dom
import type { Wordings } from '@ua/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchImageWithCors } from './browser-io.js';
import { createPlugins, PLUGIN_CATALOG } from './registry.js';

const HAN = /[\u4e00-\u9fff]/;
function expectBoth(words: Wordings | undefined): void {
  expect(words?.en).toMatch(/^[\x20-\x7e]+$/);
  expect(words?.zh).toMatch(HAN);
}

afterEach(() => vi.unstubAllGlobals());

describe('words for the person', () => {
  it('name every output in both languages', () => {
    const outputs = PLUGIN_CATALOG.filter(({ kind }) => kind === 'output');
    expect(outputs).toHaveLength(4);
    for (const { labels, descriptions, label, description } of outputs) {
      expectBoth(labels);
      expectBoth(descriptions);
      expect([label, description]).toEqual([labels!.zh, descriptions!.zh]);
    }
    const { plugins } = createPlugins('sdk', {}, {
      'webhook-multipart': { enabled: true, config: { url: 'https://hooks.example/x' } },
    });
    const made = plugins.filter((plugin) => plugin.kind === 'output');
    expect(made).toHaveLength(4);
    for (const { labels } of made) expectBoth(labels);
  });

  it.each([404, 418, 503])('tell in both why a picture did not come: HTTP %s', async (status) => {
    vi.stubGlobal('fetch', async () => new Response('', { status }));
    const { signal } = new AbortController();
    const error = await fetchImageWithCors('https://a.example/x.png', signal).catch((e) => e);
    expectBoth(error.wordings);
    expect(error.wordings.en).toBe(error.message);
    expect(error.wordings.zh).toContain(String(status));
  });
});
