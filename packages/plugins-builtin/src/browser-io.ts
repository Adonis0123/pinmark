import type { Wordings } from '@ua/core';
import type { ClipboardPort, FetchImage, GrabFrame, SaveFile } from './ports.js';
import { ImageRequestError } from './ports.js';

export const CLIPBOARD_TIMEOUT_MS = 10_000;
const TIMED_OUT: Wordings = {
  en: 'Clipboard write timed out, a permission prompt may be open',
  zh: '写入剪贴板超时，浏览器可能在等你授权',
};

/**
 * Chrome neither resolves nor rejects a clipboard write while its permission prompt is open, so
 * waiting for a rejection alone would hang forever.
 */
function withTimeout(work: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Object.assign(new Error(TIMED_OUT.en), { wordings: TIMED_OUT })),
      ms,
    );
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export function createBrowserClipboard(timeoutMs = CLIPBOARD_TIMEOUT_MS): ClipboardPort {
  // Async so that a missing `navigator.clipboard`, as on plain http pages, rejects instead of
  // throwing. The write itself still starts in the caller's task.
  return {
    writeText: async (text) => withTimeout(navigator.clipboard.writeText(text), timeoutMs),
    writePng: async (png) =>
      withTimeout(
        navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]),
        timeoutMs,
      ),
  };
}

export const saveWithAnchor: SaveFile = (blob, filename) => {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // The browser reads the URL after this task, so it cannot be released right away.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

/** Overload and outages. Every other status is an answer that stays the same. */
const isPassing = (status: number): boolean =>
  status >= 500 || status === 408 || status === 425 || status === 429;

const isRefusal = (status: number): boolean => status === 401 || status === 403 || status === 451;

function failureOf(status: number): Error {
  if (isRefusal(status)) return new DOMException(`HTTP ${status}`, 'SecurityError');
  if (isPassing(status)) {
    return new ImageRequestError({
      en: `Image request returned HTTP ${status}`,
      zh: `请求图片时返回 HTTP ${status}`,
    });
  }
  const reason =
    status === 404 || status === 410
      ? {
          en: `The image is no longer on its server (HTTP ${status})`,
          zh: `服务器上已经没有这张图（HTTP ${status}）`,
        }
      : {
          en: `The server did not send the image (HTTP ${status})`,
          zh: `服务器没有返回这张图（HTTP ${status}）`,
        };
  return new ImageRequestError(reason, { canRetry: false });
}

/**
 * Browsers report a refusal by CORS and a broken connection as the same `TypeError`. Only a status,
 * a download that breaks off and being offline tell that the site did not refuse.
 *
 * `no-store` for other origins: the page already cached the image without CORS headers, and a
 * CORS request answered from that entry fails although the server would allow it.
 */
export const fetchImageWithCors: FetchImage = async (url, signal) => {
  const isForeign = new URL(url, document.baseURI).origin !== location.origin;
  const request = fetch(url, {
    mode: 'cors',
    credentials: 'same-origin',
    cache: isForeign ? 'no-store' : 'default',
    signal,
  });
  const response = await request.catch((cause: unknown) => {
    if (navigator.onLine !== false || signal.aborted) throw cause;
    throw new ImageRequestError({ en: 'This device is offline', zh: '设备没有联网' }, { cause });
  });
  if (!response.ok) throw failureOf(response.status);
  return response.blob().catch((cause: unknown) => {
    throw new ImageRequestError({ en: 'The image download broke off', zh: '图片下载中断' }, { cause });
  });
};

export const grabFrameWithCanvas: GrabFrame = (element) =>
  new Promise((resolve, reject) => {
    // Runs synchronously up to `toBlob`, so a playing video yields the frame seen at the call.
    let canvas: HTMLCanvasElement;
    if (element.tagName === 'CANVAS') {
      canvas = element as HTMLCanvasElement;
    } else {
      const media = element as HTMLImageElement | HTMLVideoElement;
      canvas = document.createElement('canvas');
      canvas.width = 'videoWidth' in media ? media.videoWidth : media.naturalWidth;
      canvas.height = 'videoHeight' in media ? media.videoHeight : media.naturalHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('No 2D canvas available');
      context.drawImage(media, 0, 0, canvas.width, canvas.height);
    }
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('The canvas could not be encoded'));
    }, 'image/png');
  });
