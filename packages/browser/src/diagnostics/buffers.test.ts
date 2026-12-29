// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createConsoleErrorCollector,
  createFailedRequestCollector,
} from './buffers.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createConsoleErrorCollector', () => {
  it('is idempotent on start/stop, captures console + window errors, and restores originals cleanly', () => {
    let time = 1000;
    const origError = vi.fn();
    const origWarn = vi.fn();
    const fakeConsole = { error: origError, warn: origWarn } as unknown as Console;
    const fakeTarget = Object.assign(new EventTarget(), { console: fakeConsole }) as unknown as Window;

    const collector = createConsoleErrorCollector({
      target: fakeTarget,
      now: () => (time += 10),
    });

    collector.start();
    collector.start(); // idempotent: should not double-wrap

    fakeConsole.error('boom', 42);
    fakeConsole.warn('careful', { ok: true });

    const errEvt = new ErrorEvent('error', {
      message: 'ReferenceError: x is not defined',
      filename: 'https://app.test/main.js',
      lineno: 12,
      colno: 4,
    });
    fakeTarget.dispatchEvent(errEvt);

    const rejEvt = Object.assign(new Event('unhandledrejection'), {
      reason: new TypeError('bad promise'),
    });
    fakeTarget.dispatchEvent(rejEvt);

    const entries = collector.query();
    expect(entries).toHaveLength(4);
    expect(entries[0]).toEqual({ level: 'error', message: 'boom 42', at: 1010 });
    expect(entries[1]).toEqual({ level: 'warn', message: 'careful {"ok":true}', at: 1020 });
    expect(entries[2]).toEqual({
      level: 'error',
      message: 'ReferenceError: x is not defined',
      at: 1030,
      source: 'https://app.test/main.js:12:4',
    });
    expect(entries[3]).toEqual({
      level: 'error',
      message: 'TypeError: bad promise',
      at: 1040,
      source: 'unhandledrejection',
    });
    expect(origError).toHaveBeenCalledOnce();
    expect(origWarn).toHaveBeenCalledOnce();

    collector.stop();
    collector.stop(); // idempotent

    expect(fakeConsole.error).toBe(origError);
    expect(fakeConsole.warn).toBe(origWarn);

    fakeConsole.error('after stop');
    fakeTarget.dispatchEvent(new ErrorEvent('error', { message: 'ignored' }));
    expect(collector.query()).toHaveLength(4);
  });

  it('safely stringifies circular objects, throwing getters, BigInt, and caps messages at 400 chars', () => {
    const fakeConsole = { error: vi.fn(), warn: vi.fn() } as unknown as Console;
    const fakeTarget = Object.assign(new EventTarget(), { console: fakeConsole }) as unknown as Window;
    const collector = createConsoleErrorCollector({ target: fakeTarget, now: () => 100 });
    collector.start();

    const circular: Record<string, unknown> = { id: 1n };
    circular.self = circular;
    Object.defineProperty(circular, 'bad', {
      enumerable: true,
      get() {
        throw new Error('getter-fail');
      },
    });

    expect(() => fakeConsole.error('obj:', circular)).not.toThrow();
    fakeConsole.error('x'.repeat(600));

    const [first, second] = collector.query();
    expect(first!.message).toContain('[Circular]');
    expect(first!.message).toContain('[Thrown]');
    expect(first!.message).toContain('1n');
    expect(second!.message.length).toBe(400);
    expect(second!.message.endsWith('…')).toBe(true);

    collector.stop();
  });

  it('enforces ring buffer maxEntries, time window filtering, limit, and clear()', () => {
    let clock = 1000;
    const fakeConsole = { error: vi.fn(), warn: vi.fn() } as unknown as Console;
    const fakeTarget = Object.assign(new EventTarget(), { console: fakeConsole }) as unknown as Window;
    const collector = createConsoleErrorCollector({
      target: fakeTarget,
      maxEntries: 3,
      windowMs: 500,
      now: () => clock,
    });

    collector.start();
    fakeConsole.error('e1'); // 1000
    clock = 1100;
    fakeConsole.error('e2');
    clock = 1200;
    fakeConsole.error('e3');
    clock = 1300;
    fakeConsole.error('e4'); // evicts e1 (maxEntries=3)

    expect(collector.query().map((e) => e.message)).toEqual(['e2', 'e3', 'e4']);
    expect(collector.query({ since: 1150, until: 1250 }).map((e) => e.message)).toEqual(['e3']);
    expect(collector.query({ limit: 2 }).map((e) => e.message)).toEqual(['e3', 'e4']);

    clock = 1750; // e2 (1100) and e3 (1200) fall outside windowMs=500 (cutoff 1250)
    expect(collector.query().map((e) => e.message)).toEqual(['e4']);

    collector.clear();
    expect(collector.query()).toEqual([]);
    collector.stop();
  });

  it('does not clobber a later console wrapper when an earlier collector stops first', () => {
    const origError = vi.fn();
    const origWarn = vi.fn();
    const fakeConsole = { error: origError, warn: origWarn } as unknown as Console;
    const fakeTarget = Object.assign(new EventTarget(), { console: fakeConsole }) as unknown as Window;

    const first = createConsoleErrorCollector({ target: fakeTarget, now: () => 100 });
    const second = createConsoleErrorCollector({ target: fakeTarget, now: () => 200 });

    first.start();
    second.start();
    const secondErrorWrapper = fakeConsole.error;
    const secondWarnWrapper = fakeConsole.warn;

    // Stopping first out-of-order must leave second's wrappers intact and keep forwarding to originals.
    first.stop();
    expect(fakeConsole.error).toBe(secondErrorWrapper);
    expect(fakeConsole.warn).toBe(secondWarnWrapper);

    fakeConsole.error('still-captured');
    fakeConsole.warn('still-warned');

    expect(first.query()).toEqual([]);
    expect(second.query().map((e) => e.message)).toEqual(['still-captured', 'still-warned']);
    expect(origError).toHaveBeenCalledWith('still-captured');
    expect(origWarn).toHaveBeenCalledWith('still-warned');

    second.stop();
  });
});

describe('createFailedRequestCollector', () => {
  it('captures fetch >= 400 and rejected fetches as status 0, and restores fetch cleanly on stop()', async () => {
    let clock = 2000;
    const origFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/ok')) return new Response('ok', { status: 200 });
      if (url.includes('/fail-500')) return new Response('err', { status: 500 });
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    const fakeTarget = { fetch: origFetch } as unknown as Window;
    const collector = createFailedRequestCollector({
      target: fakeTarget,
      now: () => (clock += 50),
    });

    collector.start();
    collector.start(); // idempotent

    await fakeTarget.fetch('https://api.test/ok');
    await fakeTarget.fetch('https://api.test/fail-500', { method: 'post' });
    await expect(fakeTarget.fetch(new URL('https://api.test/network-down'))).rejects.toThrow(
      'Failed to fetch',
    );

    expect(collector.query()).toEqual([
      { method: 'POST', url: 'https://api.test/fail-500', status: 500, at: 2050 },
      { method: 'GET', url: 'https://api.test/network-down', status: 0, at: 2100 },
    ]);

    collector.stop();
    collector.stop(); // idempotent
    expect(fakeTarget.fetch).toBe(origFetch);

    await fakeTarget.fetch('https://api.test/fail-500', { method: 'DELETE' });
    expect(collector.query()).toHaveLength(2);
  });

  it('captures XHR 4xx/5xx, error, and timeout failures via WeakMap metadata and restores prototype', () => {
    let clock = 3000;
    class FakeXHR extends EventTarget {
      status = 0;
      responseURL = '';
      open(_method: string, _url: string | URL) {}
      send(_body?: unknown) {}
    }
    const origOpen = FakeXHR.prototype.open;
    const origSend = FakeXHR.prototype.send;

    const fakeTarget = {
      XMLHttpRequest: FakeXHR,
    } as unknown as Window;
    const collector = createFailedRequestCollector({
      target: fakeTarget,
      maxEntries: 10,
      now: () => (clock += 100),
    });

    collector.start();

    const okXhr = new FakeXHR();
    okXhr.open('GET', 'https://api.test/200');
    okXhr.send();
    okXhr.status = 200;
    okXhr.dispatchEvent(new Event('load'));

    const notFoundXhr = new FakeXHR();
    notFoundXhr.open('put', 'https://api.test/missing');
    notFoundXhr.send();
    notFoundXhr.status = 404;
    notFoundXhr.dispatchEvent(new Event('load'));

    const errXhr = new FakeXHR();
    errXhr.open('POST', 'https://api.test/offline');
    errXhr.send();
    errXhr.dispatchEvent(new Event('error'));

    const timeoutXhr = new FakeXHR();
    timeoutXhr.open('GET', 'https://api.test/slow');
    timeoutXhr.send();
    timeoutXhr.dispatchEvent(new Event('timeout'));

    expect(collector.query()).toEqual([
      { method: 'PUT', url: 'https://api.test/missing', status: 404, at: 3100 },
      { method: 'POST', url: 'https://api.test/offline', status: 0, at: 3200 },
      { method: 'GET', url: 'https://api.test/slow', status: 0, at: 3300 },
    ]);

    expect(collector.query({ since: 3150, limit: 1 })).toEqual([
      { method: 'GET', url: 'https://api.test/slow', status: 0, at: 3300 },
    ]);

    collector.stop();
    expect(FakeXHR.prototype.open).toBe(origOpen);
    expect(FakeXHR.prototype.send).toBe(origSend);

    collector.clear();
    expect(collector.query()).toEqual([]);
  });

  it('does not clobber later fetch or XHR wrappers when an earlier collector stops first', async () => {
    const origFetch = vi.fn(async () => new Response('err', { status: 503 })) as unknown as typeof fetch;
    const origOpenSpy = vi.fn();
    const origSendSpy = vi.fn();
    class FakeXHR extends EventTarget {
      status = 0;
      responseURL = '';
      open(method: string, url: string | URL) {
        origOpenSpy(method, url);
      }
      send(body?: unknown) {
        origSendSpy(body);
      }
    }

    const fakeTarget = {
      fetch: origFetch,
      XMLHttpRequest: FakeXHR,
    } as unknown as Window;

    const first = createFailedRequestCollector({ target: fakeTarget, now: () => 100 });
    const second = createFailedRequestCollector({ target: fakeTarget, now: () => 200 });

    first.start();
    second.start();
    const secondFetch = fakeTarget.fetch;
    const secondOpen = FakeXHR.prototype.open;
    const secondSend = FakeXHR.prototype.send;

    // Stopping first out-of-order must not overwrite second's fetch or XHR patches.
    first.stop();
    expect(fakeTarget.fetch).toBe(secondFetch);
    expect(FakeXHR.prototype.open).toBe(secondOpen);
    expect(FakeXHR.prototype.send).toBe(secondSend);

    await fakeTarget.fetch('https://api.test/outage', { method: 'POST' });
    const xhr = new FakeXHR();
    xhr.open('DELETE', 'https://api.test/item');
    xhr.send();
    xhr.status = 500;
    xhr.dispatchEvent(new Event('load'));

    expect(first.query()).toEqual([]);
    expect(second.query()).toEqual([
      { method: 'POST', url: 'https://api.test/outage', status: 503, at: 200 },
      { method: 'DELETE', url: 'https://api.test/item', status: 500, at: 200 },
    ]);
    expect(origFetch).toHaveBeenCalledOnce();
    expect(origOpenSpy).toHaveBeenCalledWith('DELETE', 'https://api.test/item');
    expect(origSendSpy).toHaveBeenCalledOnce();

    second.stop();
  });
});
