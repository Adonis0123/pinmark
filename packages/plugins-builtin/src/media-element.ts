import type { CapturePlugin, ImageAsset, SurfaceMeta } from '@ua/core';
import { defaultIdGen } from '@ua/core';
import { fetchImageWithCors, grabFrameWithCanvas } from './browser-io.js';
import { EMPTY_SCHEMA } from './config-schema.js';
import { definePluginMeta, pluginBase } from './meta.js';
import { asBitmap, createPixelResolver } from './pixels.js';
import type { BuiltinPorts, MediaElement } from './ports.js';
import { ImageRequestError } from './ports.js';

export const mediaElementMeta = definePluginMeta({
  id: 'media-element',
  kind: 'capture',
  label: '图片、画布和视频帧',
  description: '把页面里的图片、canvas 或视频当前帧变成可标注的画面，原图字节不改动。',
  supports: ['sdk', 'extension'],
  capabilities: ['read:clean-image', 'network'],
  defaultEnabled: true,
  status: 'ready',
  configSchema: EMPTY_SCHEMA,
});

/** `blob`: the original file, when the host app already has it. */
export type MediaTarget = MediaElement | { element: MediaElement; blob?: Blob };

const MEDIA_TYPES: Record<string, 'image' | 'canvas' | 'video'> = {
  IMG: 'image',
  CANVAS: 'canvas',
  VIDEO: 'video',
};

/** Checked by tag name: elements from a same-origin iframe fail `instanceof`. */
function mediaTypeOf(value: unknown): 'image' | 'canvas' | 'video' | undefined {
  if (typeof value !== 'object' || value === null || !('tagName' in value)) return undefined;
  const tag = String(value.tagName).toUpperCase();
  return Object.hasOwn(MEDIA_TYPES, tag) ? MEDIA_TYPES[tag] : undefined;
}

function unwrap(target: unknown): { element: MediaElement; blob?: Blob } | undefined {
  if (mediaTypeOf(target)) return { element: target as MediaElement };
  if (typeof target !== 'object' || target === null || !('element' in target)) return undefined;
  return mediaTypeOf(target.element) ? (target as { element: MediaElement; blob?: Blob }) : undefined;
}

function waitUntilLoaded(element: MediaElement, signal: AbortSignal): Promise<void> {
  const isVideo = 'videoWidth' in element;
  const isReady = () =>
    'videoWidth' in element
      ? element.readyState >= 2
      : !('naturalWidth' in element) || element.complete;
  if (isReady()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const listeners = new AbortController();
    const settle = (done: () => void) => () => {
      listeners.abort();
      done();
    };
    const options = { signal: listeners.signal };
    element.addEventListener(isVideo ? 'loadeddata' : 'load', settle(resolve), options);
    element.addEventListener(
      'error',
      settle(() => reject(new Error('The media failed to load'))),
      options,
    );
    signal.addEventListener('abort', settle(() => reject(signal.reason)), options);
  });
}

function describe(element: MediaElement): Extract<SurfaceMeta, { kind: 'media' }> {
  let naturalW: number;
  let naturalH: number;
  if ('videoWidth' in element) [naturalW, naturalH] = [element.videoWidth, element.videoHeight];
  else if ('naturalWidth' in element) {
    [naturalW, naturalH] = [element.naturalWidth, element.naturalHeight];
  } else [naturalW, naturalH] = [element.width, element.height];
  if (!(naturalW > 0 && naturalH > 0)) throw new Error('The media has no visible picture');

  const src = 'currentSrc' in element ? element.currentSrc || element.src : '';
  return {
    kind: 'media',
    mediaType: mediaTypeOf(element) ?? 'image',
    naturalW,
    naturalH,
    ...('currentTime' in element && { mediaTimeSec: element.currentTime }),
    // A data URL is the whole picture again, and `asset` already holds it.
    ...(src !== '' && !src.startsWith('data:') && { srcUrl: src }),
  };
}

/** True when a request for this image cannot fail on CORS. */
function isReadable(image: HTMLImageElement, url: string): boolean {
  if (image.crossOrigin !== null) return true;
  const { protocol, origin } = new URL(url, image.ownerDocument.baseURI);
  return protocol === 'data:' || protocol === 'blob:' || origin === location.origin;
}

const isSecurityError = (error: unknown): boolean =>
  error instanceof Error && error.name === 'SecurityError';

export type MediaElementOptions = Pick<BuiltinPorts, 'pixels' | 'grabFrame'>;

/**
 * Other-origin images without `crossorigin` come back as a link and no request is made. Their
 * bytes are fetched when an output needs them, see `withLazyPixels`.
 */
export function createMediaElementPlugin(
  options: MediaElementOptions = {},
): CapturePlugin & { readonly id: 'media-element' } {
  const resolver = options.pixels ?? createPixelResolver(fetchImageWithCors);
  const grabFrame = options.grabFrame ?? grabFrameWithCanvas;

  async function assetFromPixels(element: MediaElement, url: string): Promise<ImageAsset> {
    try {
      const blob = await grabFrame(element);
      return { kind: 'blob', blob, mime: 'image/png', source: 'original-media' };
    } catch (error) {
      // A tainted canvas has no address to fall back to.
      if (!isSecurityError(error) || url === '') throw error;
      return { kind: 'url', url, reason: 'tainted' };
    }
  }

  async function assetFromImage(image: HTMLImageElement, signal: AbortSignal): Promise<ImageAsset> {
    const url = image.currentSrc || image.src;
    const link: ImageAsset = { kind: 'url', url, reason: 'cors' };
    if (!isReadable(image, url)) return link;
    const asset = await resolver.resolve(link, signal).catch((error: unknown) => {
      signal.throwIfAborted();
      // The element is loaded, so its picture can still be drawn.
      if (error instanceof ImageRequestError) return link;
      throw error;
    });
    // SVG and similar: readable, but only its rendered pixels can be masked and sent.
    return asset.kind === 'blob' ? asset : assetFromPixels(image, url);
  }

  return {
    ...pluginBase(mediaElementMeta),
    kind: 'capture',
    canCapture: (target) => unwrap(target) !== undefined,
    async capture(target, signal) {
      const media = unwrap(target);
      if (!media) throw new Error('Expected an img, canvas or video element');
      // An aborted signal fires no event any more, so waiting for one would never end.
      signal.throwIfAborted();
      const { element } = media;
      await waitUntilLoaded(element, signal);
      const surface = describe(element);

      const given = media.blob && (await asBitmap(media.blob));
      let asset: ImageAsset;
      if (given) asset = { kind: 'blob', ...given, source: 'host-callback' };
      else if (surface.mediaType === 'image') {
        asset = await assetFromImage(element as HTMLImageElement, signal);
      } else asset = await assetFromPixels(element, surface.srcUrl ?? '');
      return { frame: { id: defaultIdGen(), surface, asset, redactionMasks: [] } };
    },
  };
}
