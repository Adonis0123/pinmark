import { formatAnnotatedMarkdown, isEnvContext } from '@ua/core';
import { describe, expect, it, vi } from 'vitest';
import { ENV, hostWith, mediaSession, pinned } from '../test/helpers.js';
import type { EnvSource } from './index.js';
import { collectEnvContext, createEnvContextEnricher } from './index.js';

const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

function source(
  nav: Partial<EnvSource['navigator']> = {},
  rest: Partial<EnvSource> = {},
): EnvSource {
  return {
    navigator: { userAgent: MAC_CHROME, language: 'zh-CN', platform: 'MacIntel', ...nav },
    screen: { width: 1920, height: 1080 },
    location: { href: 'https://user:pw@shop.example/orders/998877?token=abc#frag' },
    document: { title: '订单 me@example.com' },
    innerWidth: 1309,
    innerHeight: 783,
    devicePixelRatio: 2.2,
    ...rest,
  };
}

describe('collectEnvContext', () => {
  it('prefers userAgentData ignoring fake brands, and falls back to Chromium then user agent', () => {
    const env = collectEnvContext({
      source: source({
        userAgent: 'garbage',
        userAgentData: {
          brands: [
            { brand: 'Not/A)Brand', version: '8' },
            { brand: 'Chromium', version: '159' },
            { brand: 'Google Chrome', version: '159' },
          ],
          platform: 'macOS',
        },
      }),
    });
    expect(env?.browser).toEqual({ name: 'Chrome', version: '159' });
    expect(env?.os).toEqual({ name: 'macOS', platform: 'MacIntel' });

    const only = (brands: Array<{ brand: string; version: string }>) =>
      collectEnvContext({ source: source({ userAgentData: { brands } }) })?.browser;
    expect(only([{ brand: 'Chromium', version: '150' }])).toEqual({
      name: 'Chromium',
      version: '150',
    });
    expect(only([])).toEqual({ name: 'Chrome', version: '159.0.0.0' });
  });

  it('parses browser and OS from user agent strings', () => {
    const cases: Array<[string, string, string, { name: string; version?: string }]> = [
      [MAC_CHROME, 'Chrome', '159.0.0.0', { name: 'macOS' }],
      [`${MAC_CHROME} Edg/159.0.1.2`, 'Microsoft Edge', '159.0.1.2', { name: 'macOS' }],
      [
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0',
        'Firefox',
        '140.0',
        { name: 'Windows' },
      ],
      [
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
        'Safari',
        '18.2',
        { name: 'iOS', version: '18.2' },
      ],
      [
        'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36',
        'Chrome',
        '159.0.0.0',
        { name: 'Android' },
      ],
      ['', '', '', { name: '' }],
      ['curl/8', '', '', { name: '' }],
    ];
    for (const [userAgent, name, version, os] of cases) {
      const env = collectEnvContext({ source: source({ userAgent }) });
      expect(env?.browser, userAgent || '<empty>').toEqual({ name, version });
      expect(env?.os, userAgent || '<empty>').toEqual({ platform: 'MacIntel', ...os });
    }
  });

  it('redacts the address and the title', () => {
    const env = collectEnvContext({ source: source() });
    expect(env?.url).toBe('https://shop.example/orders/REDACTED?token=REDACTED');
    expect(env?.title).toBe('订单 REDACTED');
  });

  it('leaves invalid zoom out and keeps a measured zoom', () => {
    for (const pageZoom of [undefined, NaN, 0, -1, Infinity]) {
      const env = collectEnvContext({ source: source(), pageZoom });
      expect(env, `pageZoom=${String(pageZoom)}`).not.toHaveProperty('pageZoom');
      expect(env?.dpr, `pageZoom=${String(pageZoom)}`).toBe(2.2);
    }
    expect(collectEnvContext({ source: source(), pageZoom: 1.1 })?.pageZoom).toBe(1.1);
  });

  it('returns nothing for a window without size', () => {
    expect(collectEnvContext({ source: source({}, { innerWidth: 0 }) })).toBeUndefined();
  });

  it('writes nothing to the objects it reads', () => {
    const page = source();
    const sets: PropertyKey[] = [];
    const guard = <T extends object>(target: T): T =>
      new Proxy(target, {
        get: (t, key) => {
          const value: unknown = Reflect.get(t, key);
          return typeof value === 'object' && value !== null ? guard(value) : value;
        },
        set: (_t, key) => sets.push(key) > 0,
        defineProperty: (_t, key) => sets.push(key) > 0,
        deleteProperty: (_t, key) => sets.push(key) > 0,
      });
    expect(isEnvContext(collectEnvContext({ source: guard(page) }))).toBe(true);
    expect(sets).toEqual([]);
  });
});

describe('env-context enricher in a host', () => {
  it('ends up where core looks for the environment and adds nothing when unreadable', async () => {
    const host = await hostWith([createEnvContextEnricher({ collect: () => ENV })]);
    let session = pinned(mediaSession());
    const itemId = session.items[0]!.id;
    const [outcome] = await host.enrichItem({
      itemId,
      getSession: () => session,
      commit: (next) => (session = next),
    });
    expect(outcome?.status).toBe('applied');
    expect(session.items[0]?.enrichment.extras).toEqual({ 'env-context': ENV });
    const [body, environment] = formatAnnotatedMarkdown(session).split('## Environment');
    expect(environment).toContain('PAGE-TITLE');
    expect(body).not.toContain('PAGE-TITLE');

    const empty = createEnvContextEnricher({ collect: vi.fn(() => undefined) });
    expect(await empty.enrichItem({} as never, {} as never)).toEqual({});
  });
});
