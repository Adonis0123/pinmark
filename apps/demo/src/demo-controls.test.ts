import type { AnnotatorPlugin, OutputPlugin } from '@ua/core';
import { createPluginHost, createSession } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { controls, withDemoControls } from './demo-controls.js';
import { hostSnapshot, toArea } from './host-snapshot.js';

const session = createSession({
  scopeKey: 's',
  frame: {
    id: 'f',
    surface: { kind: 'media', mediaType: 'image', naturalW: 10, naturalH: 10 },
    asset: { kind: 'url', url: 'http://localhost:4331/room.png', reason: 'cors' },
    redactionMasks: [],
  },
});
const deliver = vi.fn(async () => 'receipt');
const output: OutputPlugin<unknown> = {
  id: 'out',
  kind: 'output',
  label: 'Out',
  supports: ['sdk'],
  format: async () => ({ kind: 'text', text: 'hello' }),
  deliver,
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  Object.assign(controls, { slow: false, failDelivery: false });
  deliver.mockClear();
  vi.useRealTimers();
});

async function run(show = vi.fn()) {
  const plugins = [withDemoControls(output as AnnotatorPlugin, show)];
  const host = createPluginHost({ host: 'sdk', plugins });
  await host.setup();
  return { result: host.runOutput('out', session), show };
}

describe('demo controls', () => {
  it('shows what the real plugin delivered', async () => {
    const { result, show } = await run();
    expect(await result).toBe('receipt');
    expect(show).toHaveBeenCalledWith('Out', { kind: 'text', text: 'hello' });
  });

  it('simulates a refused delivery without calling the plugin', async () => {
    controls.failDelivery = true;
    const { result, show } = await run();
    await expect(result).rejects.toThrow('failed to deliver');
    expect(deliver).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  });

  it('delays the end, not the start, of a slow delivery', async () => {
    controls.slow = true;
    const { result, show } = await run();
    await vi.advanceTimersByTimeAsync(2000);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(show).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    await result;
    expect(show).toHaveBeenCalledTimes(1);
  });
});

describe('host snapshot', () => {
  const viewport = { w: 1000, h: 500 };
  const area = { x: 100, y: 100, w: 200, h: 100 };

  it('moves viewport masks into the area, cut at its edges', () => {
    expect(toArea({ x: 12, y: 24, w: 5, h: 10 }, viewport, area)).toEqual({ x: 10, y: 20, w: 25, h: 50 });
    expect(toArea({ x: 0, y: 0, w: 100, h: 100 }, viewport, area)).toEqual({ x: 0, y: 0, w: 100, h: 100 });
    expect(toArea({ x: 50, y: 50, w: 5, h: 5 }, viewport, area)).toBeNull();
  });

  it('blacks out the password field and reports what it could not look into', async () => {
    document.body.innerHTML =
      '<div data-snapshot="/a.png"><input type="password"><x-login></x-login></div>';
    const target = document.body.firstElementChild!;
    const closed = document.querySelector('x-login')!.attachShadow({ mode: 'closed' });
    closed.innerHTML = '<input type="password">';
    // Unknown to happy-dom; the stacking order does not matter here.
    Object.assign(document, { elementsFromPoint: () => [] });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.localName === 'x-login') return new DOMRect(20, 80, 40, 10);
      return this.localName === 'input' ? new DOMRect(50, 50, 100, 20) : new DOMRect(0, 0, 200, 100);
    });
    vi.stubGlobal('fetch', async () => new Response(new Blob(['png'], { type: 'image/png' })));
    vi.stubGlobal('createImageBitmap', async () => ({ width: 400, height: 200, close: vi.fn() }));
    const { frame } = await hostSnapshot().capture(target, new AbortController().signal);
    expect(frame.asset).toMatchObject({ kind: 'blob', source: 'host-callback' });
    const [mask, ...others] = frame.redactionMasks;
    expect(others).toEqual([]);
    expect(mask).toEqual({
      x: expect.closeTo(25, 6),
      y: expect.closeTo(50, 6),
      w: expect.closeTo(50, 6),
      h: expect.closeTo(20, 6),
    });
    expect(frame.uninspectableRects).toEqual([
      {
        x: expect.closeTo(10, 6),
        y: expect.closeTo(80, 6),
        w: expect.closeTo(20, 6),
        h: expect.closeTo(10, 6),
      },
    ]);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});
