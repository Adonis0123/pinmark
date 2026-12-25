import { ImageUnreadableError, isImageUnreadableError } from '@ua/browser';
import type { ImageAsset, ImageCompositor } from '@ua/core';
import { readImageMime } from '@ua/core';
import type { FetchImage, PixelResolver } from './ports.js';
import { ImageRequestError } from './ports.js';

const BITMAP_MIME = /^image\/(?!svg)[\w.+-]+$/i;

/** Core sends bitmaps only: SVG is text and cannot be scanned or masked. */
export const isBitmapMime = (mime: string): boolean => BITMAP_MIME.test(mime);

/** Types whose files all begin the way `readImageMime` knows. AVIF has more than one beginning. */
const RECOGNIZED = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Same bytes, with an image type. Undefined when the content is not a bitmap. */
export async function asBitmap(blob: Blob): Promise<{ blob: Blob; mime: string } | undefined> {
  if (blob.size === 0) return undefined;
  const declared = blob.type.replace(/;.*$/s, '').trim().toLowerCase();
  const mime = await readImageMime(blob);
  // Error pages come under the type of the image too. Other types are taken at their word.
  if (mime === null && RECOGNIZED.includes(declared)) return undefined;
  if (isBitmapMime(declared)) return { blob, mime: declared };
  // Storage servers often answer with application/octet-stream; core would block that type.
  return mime === null ? undefined : { blob: new Blob([blob], { type: mime }), mime };
}

/** Whoever answers with this keeps the pixels from the page. `fetch` reports CORS that way. */
const isRefusal = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'TypeError' || error.name === 'SecurityError');

function notABitmap(blob: Blob): ImageRequestError {
  if (/^image\/svg/i.test(blob.type)) {
    const reason = {
      en: 'SVG images cannot be exported from another site',
      zh: '其他网站的 SVG 图片无法导出',
    };
    return new ImageRequestError(reason, { canRetry: false });
  }
  return new ImageRequestError({
    en: 'The server sent damaged image data',
    zh: '服务器返回的图片数据已损坏',
  });
}

const RETRY_AFTER_MS = 10_000;

/**
 * Remembers the last answer. A failed CORS request always prints a red console error that code
 * cannot suppress, so refusals and other answers that stay are remembered as well: one export asks
 * for the same pixels several times. They expire, because a broken connection looks like a refusal.
 * A failure that may pass is not remembered, so that "Try again" really tries again.
 */
export function createPixelResolver(
  fetchImage: FetchImage,
  now: () => number = Date.now,
): PixelResolver {
  let last: { url: string; result: ImageAsset | ImageRequestError; until: number } | undefined;

  async function request(
    asset: Extract<ImageAsset, { kind: 'url' }>,
    signal: AbortSignal,
  ): Promise<ImageAsset | ImageRequestError> {
    try {
      const blob = await fetchImage(asset.url, signal);
      const bitmap = await asBitmap(blob);
      return bitmap ? { kind: 'blob', ...bitmap, source: 'original-media' } : notABitmap(blob);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ImageRequestError) return error;
      if (isRefusal(error)) return asset;
      const message = error instanceof Error ? error.message : '';
      const reason = {
        en: message || 'It could not be fetched',
        zh: message === '' ? '图片无法获取' : `图片无法获取（${message}）`,
      };
      return new ImageRequestError(reason, { cause: error, canRetry: false });
    }
  }

  return {
    async resolve(asset, signal) {
      if (asset.kind === 'blob' || asset.reason === 'tainted') return asset;
      if (last?.url !== asset.url || now() >= last.until) {
        const result = await request(asset, signal);
        const isPassing = result instanceof ImageRequestError && result.canRetry;
        const isPicture = !(result instanceof Error) && result.kind === 'blob';
        const until = isPicture ? Infinity : isPassing ? 0 : now() + RETRY_AFTER_MS;
        last = { url: asset.url, result, until };
      }
      if (last.result instanceof Error) throw last.result;
      return last.result;
    },
    forget(asset) {
      if (asset.kind === 'url' && last?.url === asset.url) last = undefined;
    },
  };
}

/**
 * Fetches a linked image the first time an output really needs its pixels. Pass the result to
 * `createPluginHost({ compositor })`.
 */
export function withLazyPixels(
  compositor: ImageCompositor,
  resolver: PixelResolver,
): ImageCompositor {
  const drawing =
    <T extends { asset: ImageAsset; signal: AbortSignal }>(draw: (input: T) => Promise<Blob>) =>
    async (input: T): Promise<Blob> => {
      const asset = await resolver.resolve(input.asset, input.signal);
      if (asset.kind === 'url') throw new ImageUnreadableError(asset.reason);
      try {
        return await draw({ ...input, asset });
      } catch (error) {
        // A download can be cut short behind a valid beginning.
        if (isImageUnreadableError(error)) resolver.forget?.(input.asset);
        throw error;
      }
    };
  return {
    redact: drawing((input) => compositor.redact(input)),
    annotate: drawing((input) => compositor.annotate(input)),
    crop: drawing((input) => compositor.crop(input)),
  };
}
