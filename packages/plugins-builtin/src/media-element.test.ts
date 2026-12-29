// @vitest-environment happy-dom
import { ImageUnreadableError } from '@ua/browser';
import type { ImageAsset } from '@ua/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bytesOf, fakeCompositor, hostWith, JPEG_BYTES, never, PNG_BYTES } from '../test/helpers.js';
import type { FetchImage } from './index.js';
import {
  createMediaElementPlugin,
  createPixelResolver,
  defaultPlugins,
  fetchImageWithCors,
  withLazyPixels,
} from './index.js';

const FOREIGN = 'https://cdn.example.com/a.jpg';

function image(props: Record<string, unknown> = {}): HTMLImageElement {
  const element = document.createElement('img');
  const values = { complete: true, naturalWidth: 400, naturalHeight: 300, currentSrc: FOREIGN };
  for (const [key, value] of Object.entries({ ...values, ...props })) {
    Object.defineProperty(element, key, { value, configurable: true });
  }
  return element;
}

function element(tag: 'video' | 'canvas', props: Record<string, unknown>) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    Object.defineProperty(el, key, { value, configurable: true });
  }
  return el;
}

const jpeg = (type = 'image/jpeg') => new Blob([JPEG_BYTES], { type });
const fetcher = (blob: Blob = jpeg()) => vi.fn<FetchImage>(async () => blob);
const failing = () =>
  vi.fn<FetchImage>(async () => {
    throw new TypeError('Failed to fetch');
  });
const tainted = async () => {
  throw new DOMException('The canvas has been tainted', 'SecurityError');
};
const link: ImageAsset = { kind: 'url', url: FOREIGN, reason: 'cors' };

async function assetOf(
  target: unknown,
  options: { fetchImage?: FetchImage; grabFrame?: () => Promise<Blob> } = {},
) {
  const pixels = createPixelResolver(options.fetchImage ?? fetcher());
  const plugin = createMediaElementPlugin({ ...options, pixels });
  const host = await hostWith([plugin]);
  return (await host.capture(target)).frame;
}

afterEach(() => vi.unstubAllGlobals());

describe('media-element targets', () => {
  it('accepts images, canvases and videos only, and rejects media without a picture', async () => {
    const { canCapture } = createMediaElementPlugin();
    for (const tag of ['img', 'canvas', 'video']) {
      expect(canCapture(document.createElement(tag))).toBe(true);
      expect(canCapture({ element: document.createElement(tag) })).toBe(true);
    }
    for (const other of [undefined, null, 'img', {}, document.createElement('div'), { element: 1 }]) {
      expect(canCapture(other)).toBe(false);
    }
    await expect(assetOf(image({ naturalWidth: 0 }))).rejects.toMatchObject({ code: 'CAPTURE' });
  });

  it('waits for a loading image and reports a broken one', async () => {
    const loading = image({ complete: false });
    const frame = assetOf(loading);
    setTimeout(() => loading.dispatchEvent(new Event('load')), 5);
    expect((await frame).surface).toMatchObject({ naturalW: 400, naturalH: 300, srcUrl: FOREIGN });

    const broken = image({ complete: false });
    const failure = assetOf(broken);
    setTimeout(() => broken.dispatchEvent(new Event('error')), 5);
    await expect(failure).rejects.toMatchObject({ code: 'CAPTURE' });
  });
});

describe('media-element cancellation', () => {
  it('rejects at once for a loading picture or video when aborted before or during load', async () => {
    const { capture } = createMediaElementPlugin();
    const cases: Array<[string, () => HTMLImageElement | HTMLVideoElement | HTMLCanvasElement]> = [
      ['picture', () => image({ complete: false })],
      ['video', () => element('video', { videoWidth: 0, readyState: 0 })],
    ];
    for (const [name, target] of cases) {
      const before = AbortSignal.abort(new Error('closed'));
      await expect(capture(target(), before), `${name} pre-aborted`).rejects.toThrow('closed');

      const controller = new AbortController();
      const pending = capture(target(), controller.signal);
      controller.abort(new Error('closed later'));
      await expect(pending, `${name} mid-load`).rejects.toThrow('closed later');
    }
  });
});

describe('media-element requests', () => {
  it('makes none on creation, setup, canCapture or capture of a foreign image', async () => {
    const fetchImage = fetcher();
    const globalFetch = vi.fn();
    vi.stubGlobal('fetch', globalFetch);
    const host = await hostWith(defaultPlugins('sdk', { fetchImage }));
    const { frame } = await host.capture(image());
    expect(frame.asset).toEqual(link);
    expect(fetchImage).not.toHaveBeenCalled();
    expect(globalFetch).not.toHaveBeenCalled();
  });
});

describe('fallback chain', () => {
  it('uses host-supplied bytes without fetching and omits data URLs from metadata', async () => {
    const fetchImage = fetcher();
    const { asset } = await assetOf({ element: image(), blob: jpeg() }, { fetchImage });
    expect(asset).toMatchObject({ kind: 'blob', mime: 'image/jpeg', source: 'host-callback' });
    expect(asset.kind === 'blob' && (await bytesOf(asset.blob))).toEqual([...JPEG_BYTES]);
    expect(fetchImage).not.toHaveBeenCalled();

    const { surface } = await assetOf(image({ currentSrc: 'data:image/jpeg;base64,AAAA' }));
    expect(surface).not.toHaveProperty('srcUrl');
  });

  it('fetches original bytes for same-origin, data URL, and crossorigin images', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['same origin', { currentSrc: `${location.origin}/a.jpg` }],
      ['data URL', { currentSrc: 'data:image/jpeg;base64,AAAA' }],
      ['crossorigin attribute', { crossOrigin: 'anonymous' }],
    ];
    for (const [name, props] of cases) {
      const { asset } = await assetOf(image(props));
      expect(asset, name).toMatchObject({
        kind: 'blob',
        mime: 'image/jpeg',
        source: 'original-media',
      });
      expect(asset.kind === 'blob' && (await bytesOf(asset.blob)), name).toEqual([...JPEG_BYTES]);
    }
  });

  it('draws readable SVG via grabFrame and falls back to address when tainted', async () => {
    const grabFrame = vi.fn(async () => new Blob([PNG_BYTES], { type: 'image/png' }));
    const svg = image({ currentSrc: `${location.origin}/a.svg` });
    const drawn = await assetOf(svg, {
      fetchImage: fetcher(new Blob(['<svg/>'], { type: 'image/svg+xml' })),
      grabFrame,
    });
    expect(drawn.asset).toMatchObject({ kind: 'blob', mime: 'image/png' });

    const own = image({ currentSrc: `${location.origin}/a.jpg` });
    const fallback = await assetOf(own, { fetchImage: failing(), grabFrame: tainted });
    expect(fallback.asset).toEqual({
      kind: 'url',
      url: `${location.origin}/a.jpg`,
      reason: 'tainted',
    });
  });
});

describe('video and canvas', () => {
  const video = { videoWidth: 640, videoHeight: 360, readyState: 4, currentTime: 0, currentSrc: 'https://v.example/a.mp4' };

  it('captures the current video frame with its time', async () => {
    const grabFrame = vi.fn(async () => new Blob([PNG_BYTES], { type: 'image/png' }));
    const frame = await assetOf(element('video', video), { grabFrame });
    expect(frame.surface).toMatchObject({ mediaType: 'video', mediaTimeSec: 0, naturalW: 640 });
    expect(frame.asset).toMatchObject({ kind: 'blob', mime: 'image/png' });
  });

  it('degrades a foreign video to its address and fails for a tainted canvas', async () => {
    const { asset } = await assetOf(element('video', video), { grabFrame: tainted });
    expect(asset).toEqual({ kind: 'url', url: 'https://v.example/a.mp4', reason: 'tainted' });

    const canvas = element('canvas', { width: 10, height: 10 });
    await expect(assetOf(canvas, { grabFrame: tainted })).rejects.toMatchObject({ code: 'CAPTURE' });
  });
});

describe('createPixelResolver', () => {
  it('asks once per image, remembers success, and expires failures after 10 seconds', async () => {
    const okFetch = fetcher();
    const okPixels = createPixelResolver(okFetch);
    const first = await okPixels.resolve(link, never);
    expect(first).toMatchObject({ kind: 'blob' });
    expect(await okPixels.resolve(link, never)).toBe(first);
    expect(okFetch).toHaveBeenCalledTimes(1);

    let time = 0;
    const failFetch = failing();
    const failPixels = createPixelResolver(failFetch, () => time);
    expect(await failPixels.resolve(link, never)).toBe(link);
    time = 9_999;
    await failPixels.resolve(link, never);
    expect(failFetch).toHaveBeenCalledTimes(1);
    time = 10_000;
    await failPixels.resolve(link, never);
    expect(failFetch).toHaveBeenCalledTimes(2);
  });

  it('rejects when aborted (forgetting attempt) and never requests tainted sources', async () => {
    const controller = new AbortController();
    const fetchImage = failing();
    const pixels = createPixelResolver(fetchImage);
    controller.abort(new Error('stop'));
    await expect(pixels.resolve(link, controller.signal)).rejects.toThrow('stop');
    await pixels.resolve(link, never);
    expect(fetchImage).toHaveBeenCalledTimes(2);

    const taintFetch = fetcher();
    const asset: ImageAsset = { ...link, reason: 'tainted' } as ImageAsset;
    expect(await createPixelResolver(taintFetch).resolve(asset, never)).toBe(asset);
    expect(taintFetch).not.toHaveBeenCalled();
  });

  it('recognizes octet-stream bitmaps and retries damaged blobs on the next try', async () => {
    const octetPixels = createPixelResolver(fetcher(jpeg('application/octet-stream')));
    const asset = await octetPixels.resolve(link, never);
    expect(asset).toMatchObject({ kind: 'blob', mime: 'image/jpeg' });
    expect(asset.kind === 'blob' && asset.blob.type).toBe('image/jpeg');
    expect(asset.kind === 'blob' && (await bytesOf(asset.blob))).toEqual([...JPEG_BYTES]);

    const damagedCases: Array<[string, Blob]> = [
      ['an error page', new Blob(['<html>'], { type: 'text/html' })],
      ['an error page under the type of the image', new Blob(['<html>'], { type: 'image/png' })],
      ['an empty file', new Blob([], { type: 'image/png' })],
    ];
    for (const [name, blob] of damagedCases) {
      const fetchImage = vi.fn(async () => blob);
      const pixels = createPixelResolver(fetchImage);
      await expect(pixels.resolve(link, never), name).rejects.toMatchObject({
        canRetry: true,
        message: expect.stringContaining('damaged'),
      });
      fetchImage.mockResolvedValueOnce(jpeg('image/jpeg'));
      expect(await pixels.resolve(link, never), `${name} retry`).toMatchObject({ kind: 'blob' });
    }
  });

  it('rejects foreign SVG and preserves custom request errors without retry', async () => {
    const svg = new Blob(['<svg/>'], { type: 'image/svg+xml' });
    await expect(createPixelResolver(async () => svg).resolve(link, never)).rejects.toMatchObject({
      canRetry: false,
    });

    const pixels = createPixelResolver(async () => Promise.reject(new Error('The proxy is down')));
    await expect(pixels.resolve(link, never)).rejects.toMatchObject({
      canRetry: false,
      message: 'The proxy is down',
    });
  });
});

describe('withLazyPixels', () => {
  it('loads a linked image when it is drawn, and names the reason when it cannot', async () => {
    const compositor = fakeCompositor();
    const input = { asset: link, masks: [], signal: never };
    const good = withLazyPixels(compositor, createPixelResolver(fetcher()));
    await good.annotate({ ...input, items: [] });
    expect(compositor.annotate.mock.calls[0]?.[0].asset.kind).toBe('blob');
    const bad = withLazyPixels(compositor, createPixelResolver(failing()));
    await expect(bad.redact(input)).rejects.toThrow('cors');
    expect(compositor.redact).not.toHaveBeenCalled();
  });
});

describe('a request that failed for now', () => {
  const respond = (status: number) => vi.fn(async () => new Response(jpeg('image/jpeg'), { status }));
  const resolver = () => createPixelResolver(fetchImageWithCors);

  it('retries passing HTTP statuses (408, 429, 500, 503) at once', async () => {
    for (const status of [408, 429, 500, 503]) {
      vi.stubGlobal('fetch', respond(status));
      const pixels = resolver();
      await expect(pixels.resolve(link, never), `HTTP ${status}`).rejects.toThrow(String(status));
      vi.stubGlobal('fetch', respond(200));
      expect(await pixels.resolve(link, never), `HTTP ${status} retry`).toMatchObject({
        kind: 'blob',
      });
    }
  });

  it('treats HTTP 401/403/451 as refusals and caches non-retryable HTTP 400/404/410', async () => {
    for (const status of [401, 403, 451]) {
      vi.stubGlobal('fetch', respond(status));
      expect(await resolver().resolve(link, never), `HTTP ${status}`).toBe(link);
    }

    for (const status of [400, 404, 410]) {
      vi.stubGlobal('fetch', respond(status));
      const pixels = resolver();
      const failure = { canRetry: false, message: expect.stringContaining(`HTTP ${status}`) };
      await expect(pixels.resolve(link, never), `HTTP ${status} #1`).rejects.toMatchObject(failure);
      await expect(pixels.resolve(link, never), `HTTP ${status} #2`).rejects.toMatchObject(failure);
      expect(fetch, `HTTP ${status} cached`).toHaveBeenCalledTimes(1);
    }
  });

  it('downloads again after a picture that could not be decoded', async () => {
    vi.stubGlobal('fetch', respond(200));
    const annotate = vi.fn(async () => jpeg('image/jpeg'));
    annotate.mockRejectedValueOnce(new ImageUnreadableError('decode'));
    const lazy = withLazyPixels({ ...fakeCompositor(), annotate }, resolver());
    const input = { asset: link, masks: [], items: [], signal: never };
    await expect(lazy.annotate(input)).rejects.toThrow('decode');
    await lazy.annotate(input);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('tells being offline from a CORS refusal and reports a download that breaks off', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await resolver().resolve(link, never)).toBe(link);
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await expect(resolver().resolve(link, never)).rejects.toThrow('offline');
    onLine.mockRestore();

    const blob = () => Promise.reject(new TypeError('network error'));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob })));
    await expect(resolver().resolve(link, never)).rejects.toThrow('broke off');
  });
});
