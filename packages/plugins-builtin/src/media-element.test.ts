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
  it('accepts images, canvases and videos only', () => {
    const { canCapture } = createMediaElementPlugin();
    for (const tag of ['img', 'canvas', 'video']) {
      expect(canCapture(document.createElement(tag))).toBe(true);
      expect(canCapture({ element: document.createElement(tag) })).toBe(true);
    }
    for (const other of [undefined, null, 'img', {}, document.createElement('div'), { element: 1 }]) {
      expect(canCapture(other)).toBe(false);
    }
  });

  it('rejects media without a picture', async () => {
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
  it.each([
    ['picture', () => image({ complete: false })],
    ['video', () => element('video', { videoWidth: 0, readyState: 0 })],
  ])('rejects at once for a %s that is still loading', async (_name, target) => {
    const { capture } = createMediaElementPlugin();
    const before = AbortSignal.abort(new Error('closed'));
    await expect(capture(target(), before)).rejects.toThrow('closed');

    const controller = new AbortController();
    const pending = capture(target(), controller.signal);
    controller.abort(new Error('closed later'));
    await expect(pending).rejects.toThrow('closed later');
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
  it('1. uses the bytes the host already has', async () => {
    const fetchImage = fetcher();
    const { asset } = await assetOf({ element: image(), blob: jpeg() }, { fetchImage });
    expect(asset).toMatchObject({ kind: 'blob', mime: 'image/jpeg', source: 'host-callback' });
    expect(asset.kind === 'blob' && (await bytesOf(asset.blob))).toEqual([...JPEG_BYTES]);
    expect(fetchImage).not.toHaveBeenCalled();
  });

  it.each([
    ['same origin', { currentSrc: `${location.origin}/a.jpg` }],
    ['data URL', { currentSrc: 'data:image/jpeg;base64,AAAA' }],
    ['crossorigin attribute', { crossOrigin: 'anonymous' }],
  ])('2. fetches the original bytes: %s', async (_name, props) => {
    const { asset } = await assetOf(image(props));
    expect(asset).toMatchObject({ kind: 'blob', mime: 'image/jpeg', source: 'original-media' });
    expect(asset.kind === 'blob' && (await bytesOf(asset.blob))).toEqual([...JPEG_BYTES]);
  });

  it('2. draws a readable SVG, whose bytes could not be sent', async () => {
    const grabFrame = vi.fn(async () => new Blob([PNG_BYTES], { type: 'image/png' }));
    const svg = image({ currentSrc: `${location.origin}/a.svg` });
    const { asset } = await assetOf(svg, {
      fetchImage: fetcher(new Blob(['<svg/>'], { type: 'image/svg+xml' })),
      grabFrame,
    });
    expect(asset).toMatchObject({ kind: 'blob', mime: 'image/png' });
  });

  it('3. falls back to the address when nothing can be read', async () => {
    const own = image({ currentSrc: `${location.origin}/a.jpg` });
    const { asset } = await assetOf(own, { fetchImage: failing(), grabFrame: tainted });
    expect(asset).toEqual({ kind: 'url', url: `${location.origin}/a.jpg`, reason: 'tainted' });
  });

  it('leaves a data URL out of the metadata', async () => {
    const { surface } = await assetOf(image({ currentSrc: 'data:image/jpeg;base64,AAAA' }));
    expect(surface).not.toHaveProperty('srcUrl');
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

  it('degrades a foreign video to its address', async () => {
    const { asset } = await assetOf(element('video', video), { grabFrame: tainted });
    expect(asset).toEqual({ kind: 'url', url: 'https://v.example/a.mp4', reason: 'tainted' });
  });

  it('fails for a tainted canvas, which has no address', async () => {
    const canvas = element('canvas', { width: 10, height: 10 });
    await expect(assetOf(canvas, { grabFrame: tainted })).rejects.toMatchObject({ code: 'CAPTURE' });
  });
});

describe('createPixelResolver', () => {
  it('asks once per image and remembers success', async () => {
    const fetchImage = fetcher();
    const pixels = createPixelResolver(fetchImage);
    const first = await pixels.resolve(link, never);
    expect(first).toMatchObject({ kind: 'blob' });
    expect(await pixels.resolve(link, never)).toBe(first);
    expect(fetchImage).toHaveBeenCalledTimes(1);
  });

  it('remembers a failure for a short time only', async () => {
    let time = 0;
    const fetchImage = failing();
    const pixels = createPixelResolver(fetchImage, () => time);
    expect(await pixels.resolve(link, never)).toBe(link);
    time = 9_999;
    await pixels.resolve(link, never);
    expect(fetchImage).toHaveBeenCalledTimes(1);
    time = 10_000;
    await pixels.resolve(link, never);
    expect(fetchImage).toHaveBeenCalledTimes(2);
  });

  it('rejects when aborted and forgets that attempt', async () => {
    const controller = new AbortController();
    const fetchImage = failing();
    const pixels = createPixelResolver(fetchImage);
    controller.abort(new Error('stop'));
    await expect(pixels.resolve(link, controller.signal)).rejects.toThrow('stop');
    await pixels.resolve(link, never);
    expect(fetchImage).toHaveBeenCalledTimes(2);
  });

  it('never requests a tainted source again', async () => {
    const fetchImage = fetcher();
    const asset: ImageAsset = { ...link, reason: 'tainted' } as ImageAsset;
    expect(await createPixelResolver(fetchImage).resolve(asset, never)).toBe(asset);
    expect(fetchImage).not.toHaveBeenCalled();
  });

  it('recognizes images served as octet-stream and keeps the bytes', async () => {
    const pixels = createPixelResolver(fetcher(jpeg('application/octet-stream')));
    const asset = await pixels.resolve(link, never);
    expect(asset).toMatchObject({ kind: 'blob', mime: 'image/jpeg' });
    expect(asset.kind === 'blob' && asset.blob.type).toBe('image/jpeg');
    expect(asset.kind === 'blob' && (await bytesOf(asset.blob))).toEqual([...JPEG_BYTES]);
  });

  it.each([
    ['an error page', new Blob(['<html>'], { type: 'text/html' })],
    ['an error page under the type of the image', new Blob(['<html>'], { type: 'image/png' })],
    ['an empty file', new Blob([], { type: 'image/png' })],
  ])('calls %s damaged, and asks again on the next try', async (_name, blob) => {
    const fetchImage = vi.fn(async () => blob);
    const pixels = createPixelResolver(fetchImage);
    await expect(pixels.resolve(link, never)).rejects.toMatchObject({ canRetry: true, message: expect.stringContaining('damaged') });
    fetchImage.mockResolvedValueOnce(jpeg('image/jpeg'));
    expect(await pixels.resolve(link, never)).toMatchObject({ kind: 'blob' });
  });

  it('says that an SVG of another site cannot be exported', async () => {
    const svg = new Blob(['<svg/>'], { type: 'image/svg+xml' });
    await expect(createPixelResolver(async () => svg).resolve(link, never)).rejects.toMatchObject({ canRetry: false });
  });

  it('passes on what an own request says, without calling it a refusal', async () => {
    const pixels = createPixelResolver(async () => Promise.reject(new Error('The proxy is down')));
    await expect(pixels.resolve(link, never)).rejects.toMatchObject({ canRetry: false, message: 'The proxy is down' });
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

  it.each([408, 429, 500, 503])('HTTP %i can be tried again at once', async (status) => {
    vi.stubGlobal('fetch', respond(status));
    const pixels = resolver();
    await expect(pixels.resolve(link, never)).rejects.toThrow(String(status));
    vi.stubGlobal('fetch', respond(200));
    expect(await pixels.resolve(link, never)).toMatchObject({ kind: 'blob' });
  });

  it.each([401, 403, 451])('HTTP %i counts as a refusal', async (status) => {
    vi.stubGlobal('fetch', respond(status));
    expect(await resolver().resolve(link, never)).toBe(link);
  });

  it.each([400, 404, 410])('HTTP %i is named, and not asked for again right away', async (status) => {
    vi.stubGlobal('fetch', respond(status));
    const pixels = resolver();
    const failure = { canRetry: false, message: expect.stringContaining(`HTTP ${status}`) };
    await expect(pixels.resolve(link, never)).rejects.toMatchObject(failure);
    await expect(pixels.resolve(link, never)).rejects.toMatchObject(failure);
    expect(fetch).toHaveBeenCalledTimes(1);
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

  it('tells being offline from a CORS refusal, which looks the same', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await resolver().resolve(link, never)).toBe(link);
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await expect(resolver().resolve(link, never)).rejects.toThrow('offline');
    onLine.mockRestore();
  });

  it('reports a download that breaks off', async () => {
    const blob = () => Promise.reject(new TypeError('network error'));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob })));
    await expect(resolver().resolve(link, never)).rejects.toThrow('broke off');
  });
});
