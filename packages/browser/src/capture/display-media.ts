import type { SurfaceMeta, Wordings } from '@ua/core';
import { prepareDomSnapshot, recheckSnapshot } from '../dom/snapshot.js';
import type { DomSnapshot } from '../dom/snapshot.js';
import { measureViewport } from '../dom/viewport.js';

export type DisplayMediaCaptureOptions = {
  document?: Document;
  /** Hides the annotator overlay after consent and returns a restore callback. */
  hideOverlay?: () => () => void;
  getDisplayMedia?: MediaDevices['getDisplayMedia'];
  signal?: AbortSignal;
};

export type ViewportCaptureOutput = {
  blob: Blob;
  surface: Extract<SurfaceMeta, { kind: 'viewport' }>;
  snapshot: DomSnapshot;
  warnings: string[];
};

type CaptureHandleConfig = {
  handle: string;
  exposeOrigin?: boolean;
  permittedOrigins?: string[];
};

type CaptureHandle = {
  origin?: string;
  handle?: string;
};

type ExtendedMediaDevices = MediaDevices & {
  setCaptureHandleConfig?: (config: CaptureHandleConfig) => void;
};

type ExtendedMediaTrackSettings = MediaTrackSettings & {
  displaySurface?: string;
};

type ExtendedMediaStreamTrack = MediaStreamTrack & {
  getCaptureHandle?: () => CaptureHandle | null;
};

type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, metadata: unknown) => void) => number;
};

type DisplayMediaConstraints = DisplayMediaStreamOptions & {
  preferCurrentTab?: boolean;
  selfBrowserSurface?: 'include' | 'exclude';
  surfaceSwitching?: 'include' | 'exclude';
};

const UNSUPPORTED_WORDINGS: Wordings = {
  en: 'Browser tab capture is not supported in this environment',
  zh: '当前浏览器不支持标签页截屏',
};

const WRONG_TAB_WORDINGS: Wordings = {
  en: 'Select the current tab to capture this page',
  zh: '请选择当前标签页进行截屏',
};

const NO_VIDEO_WORDINGS: Wordings = {
  en: 'Screen capture returned no video frame',
  zh: '截屏未返回视频画面',
};

const DRIFT_WARNING =
  'Page layout or scroll changed during capture; DOM positions may be stale.';

function bilingualError(
  wordings: Wordings,
  extras?: { code?: string; canRetry?: boolean; cause?: unknown },
): Error {
  const error = new Error(wordings.en, extras?.cause !== undefined ? { cause: extras.cause } : {});
  return Object.assign(error, {
    wordings,
    ...(extras?.code !== undefined && { code: extras.code }),
    ...(extras?.canRetry !== undefined && { canRetry: extras.canRetry }),
  });
}

function stopStreamTracks(target: MediaStream): void {
  for (const track of target.getTracks()) {
    try {
      track.stop();
    } catch {
      // Best-effort track teardown.
    }
  }
}

function createEphemeralHandle(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `pinmark-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function nextFrame(view: Window | null, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    let settled = false;
    const raf =
      typeof view?.requestAnimationFrame === 'function'
        ? view.requestAnimationFrame.bind(view)
        : typeof globalThis.requestAnimationFrame === 'function'
          ? globalThis.requestAnimationFrame.bind(globalThis)
          : null;
    const cancelRaf =
      typeof view?.cancelAnimationFrame === 'function'
        ? view.cancelAnimationFrame.bind(view)
        : typeof globalThis.cancelAnimationFrame === 'function'
          ? globalThis.cancelAnimationFrame.bind(globalThis)
          : null;
    let rafId: number | undefined;
    let timerId: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      if (rafId !== undefined) cancelRaf?.(rafId);
      if (timerId !== undefined) clearTimeout(timerId);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(signal?.reason);
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (raf) rafId = raf(() => finish());
    else timerId = setTimeout(finish, 0);
  });
}

function waitForLoadedData(video: HTMLVideoElement, signal?: AbortSignal): Promise<void> {
  if (video.readyState >= 2 || (video.videoWidth > 0 && video.videoHeight > 0)) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    let settled = false;
    const cleanup = () => {
      video.removeEventListener('loadeddata', onLoaded);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };
    const onLoaded = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(bilingualError(NO_VIDEO_WORDINGS, { code: 'CAPTURE_NO_VIDEO', canRetry: true }));
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(signal?.reason);
    };
    video.addEventListener('loadeddata', onLoaded, { once: true });
    video.addEventListener('error', onError, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function waitForVideoFrame(
  video: VideoWithFrameCallback,
  view: Window | null,
  signal?: AbortSignal,
): Promise<void> {
  if (typeof video.requestVideoFrameCallback === 'function') {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        reject(signal?.reason);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      video.requestVideoFrameCallback!(() => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolve();
      });
    });
  }
  return waitForLoadedData(video, signal).then(() => nextFrame(view, signal));
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function resolveCropRegion(
  videoW: number,
  videoH: number,
  viewport: { w: number; h: number },
  clientW: number,
  clientH: number,
  dpr: number,
): { cropW: number; cropH: number; cssW: number; cssH: number } {
  const safeViewW = viewport.w > 0 ? viewport.w : videoW / dpr;
  const safeViewH = viewport.h > 0 ? viewport.h : videoH / dpr;
  const hasScrollbarX = clientW > 0 && safeViewW - clientW >= 1;
  const hasScrollbarY = clientH > 0 && safeViewH - clientH >= 1;

  if (!hasScrollbarX && !hasScrollbarY) {
    return { cropW: videoW, cropH: videoH, cssW: safeViewW, cssH: safeViewH };
  }

  const innerW = hasScrollbarX ? clientW : safeViewW;
  const innerH = hasScrollbarY ? clientH : safeViewH;
  const outerScaleX = videoW / safeViewW;
  const outerScaleY = videoH / safeViewH;
  const innerScaleX = videoW / innerW;
  const innerScaleY = videoH / innerH;
  const outerRatioErr =
    Math.abs(outerScaleX - outerScaleY) / Math.max(outerScaleX, outerScaleY);
  const innerRatioErr =
    Math.abs(innerScaleX - innerScaleY) / Math.max(innerScaleX, innerScaleY);

  let videoIncludesScrollbar: boolean;
  if (Math.abs(outerRatioErr - innerRatioErr) > 0.002) {
    videoIncludesScrollbar = outerRatioErr < innerRatioErr;
  } else {
    const outerDprErr = Math.abs(outerScaleX - dpr) + Math.abs(outerScaleY - dpr);
    const innerDprErr = Math.abs(innerScaleX - dpr) + Math.abs(innerScaleY - dpr);
    videoIncludesScrollbar = outerDprErr <= innerDprErr;
  }

  if (!videoIncludesScrollbar) {
    return { cropW: videoW, cropH: videoH, cssW: innerW, cssH: innerH };
  }

  const cropW = hasScrollbarX
    ? Math.max(1, Math.min(videoW, Math.round(videoW * (clientW / safeViewW))))
    : videoW;
  const cropH = hasScrollbarY
    ? Math.max(1, Math.min(videoH, Math.round(videoH * (clientH / safeViewH))))
    : videoH;
  return {
    cropW,
    cropH,
    cssW: safeViewW * (cropW / videoW),
    cssH: safeViewH * (cropH / videoH),
  };
}

async function encodeVideoFrame(
  doc: Document,
  video: HTMLVideoElement,
  cropW: number,
  cropH: number,
  signal?: AbortSignal,
): Promise<Blob> {
  signal?.throwIfAborted();
  if (typeof OffscreenCanvas === 'function') {
    const canvas = new OffscreenCanvas(cropW, cropH);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(video, 0, 0, cropW, cropH, 0, 0, cropW, cropH);
      const blob = await raceAbort(canvas.convertToBlob({ type: 'image/png' }), signal);
      signal?.throwIfAborted();
      return blob;
    }
  }
  const canvas = doc.createElement('canvas');
  canvas.width = cropW;
  canvas.height = cropH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is not available');
  }
  ctx.drawImage(video, 0, 0, cropW, cropH, 0, 0, cropW, cropH);
  const blob = await raceAbort(
    new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error('Failed to encode captured frame as PNG'));
      }, 'image/png');
    }),
    signal,
  );
  signal?.throwIfAborted();
  return blob;
}

/**
 * Captures the current browser tab viewport via `getDisplayMedia` with ephemeral CaptureHandle
 * wrong-tab verification, post-consent overlay hiding, scrollbar gutter cropping, and DOM drift
 * rechecking.
 */
export async function captureDisplayMediaViewport(
  options: DisplayMediaCaptureOptions = {},
): Promise<ViewportCaptureOutput> {
  const { signal, hideOverlay } = options;
  signal?.throwIfAborted();

  const doc = options.document ?? document;
  const view = doc.defaultView;
  const nav = view?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  const mediaDevices = nav?.mediaDevices as ExtendedMediaDevices | undefined;
  const requestDisplayMedia =
    options.getDisplayMedia ??
    (typeof mediaDevices?.getDisplayMedia === 'function'
      ? mediaDevices.getDisplayMedia.bind(mediaDevices)
      : undefined);

  if (!requestDisplayMedia) {
    throw bilingualError(UNSUPPORTED_WORDINGS, { code: 'CAPTURE_UNSUPPORTED', canRetry: false });
  }

  const captureHandleId = createEphemeralHandle();
  let captureHandleConfigured = false;
  let stream: MediaStream | undefined;
  let restoreOverlay: (() => void) | undefined;
  let video: VideoWithFrameCallback | undefined;

  try {
    if (typeof mediaDevices?.setCaptureHandleConfig === 'function') {
      try {
        mediaDevices.setCaptureHandleConfig({
          handle: captureHandleId,
          exposeOrigin: true,
          permittedOrigins: ['*'],
        });
        captureHandleConfigured = true;
      } catch {
        // Non-top-level or restricted frames may reject setCaptureHandleConfig; continue.
      }
    }

    const constraints: DisplayMediaConstraints = {
      video: { displaySurface: 'browser' } as MediaTrackConstraints,
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
      surfaceSwitching: 'exclude',
    };
    const displayMediaPromise = requestDisplayMedia(constraints);
    try {
      stream = await raceAbort(displayMediaPromise, signal);
    } catch (error) {
      if (signal?.aborted) {
        void displayMediaPromise.then(stopStreamTracks, () => undefined);
      }
      throw error;
    }
    signal?.throwIfAborted();

    const track = stream.getVideoTracks()[0] as ExtendedMediaStreamTrack | undefined;
    if (!track) {
      throw bilingualError(NO_VIDEO_WORDINGS, { code: 'CAPTURE_NO_VIDEO', canRetry: true });
    }

    const handleInfo =
      typeof track.getCaptureHandle === 'function' ? track.getCaptureHandle() : undefined;
    if (captureHandleConfigured && typeof track.getCaptureHandle === 'function') {
      if (handleInfo?.handle !== captureHandleId) {
        throw bilingualError(WRONG_TAB_WORDINGS, { code: 'CAPTURE_WRONG_TAB', canRetry: true });
      }
    } else if (handleInfo?.handle && handleInfo.handle !== captureHandleId) {
      throw bilingualError(WRONG_TAB_WORDINGS, { code: 'CAPTURE_WRONG_TAB', canRetry: true });
    }

    const initialSettings =
      typeof track.getSettings === 'function'
        ? (track.getSettings() as ExtendedMediaTrackSettings)
        : undefined;
    if (
      typeof initialSettings?.displaySurface === 'string' &&
      initialSettings.displaySurface !== 'browser'
    ) {
      throw bilingualError(WRONG_TAB_WORDINGS, { code: 'CAPTURE_WRONG_TAB', canRetry: true });
    }

    restoreOverlay = hideOverlay?.();
    const before = prepareDomSnapshot(doc);

    video = doc.createElement('video') as VideoWithFrameCallback;
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.srcObject = stream;

    if (typeof video.play === 'function') {
      await raceAbort(Promise.resolve(video.play()), signal);
    }
    await nextFrame(view, signal);
    await nextFrame(view, signal);
    await waitForVideoFrame(video, view, signal);
    signal?.throwIfAborted();

    const settings = typeof track.getSettings === 'function' ? track.getSettings() : undefined;
    const videoW = video.videoWidth || settings?.width || 0;
    const videoH = video.videoHeight || settings?.height || 0;
    if (!(videoW > 0 && videoH > 0)) {
      throw bilingualError(NO_VIDEO_WORDINGS, { code: 'CAPTURE_NO_VIDEO', canRetry: true });
    }

    const viewport = measureViewport(doc);
    const dpr = view?.devicePixelRatio || 1;
    const { cropW, cropH, cssW, cssH } = resolveCropRegion(
      videoW,
      videoH,
      viewport,
      doc.documentElement?.clientWidth ?? 0,
      doc.documentElement?.clientHeight ?? 0,
      dpr,
    );

    const blob = await encodeVideoFrame(doc, video, cropW, cropH, signal);
    const snapshot = recheckSnapshot(before, { document: doc });
    const warnings = snapshot.stale ? [DRIFT_WARNING] : [];

    const surface: Extract<SurfaceMeta, { kind: 'viewport' }> = {
      kind: 'viewport',
      pageUrl: doc.location?.href ?? view?.location?.href ?? '',
      pageTitle: doc.title ?? '',
      geometry: {
        bitmapW: cropW,
        bitmapH: cropH,
        cssRect: { x: 0, y: 0, w: cssW, h: cssH },
      },
      dpr,
      scrollX: view?.scrollX ?? 0,
      scrollY: view?.scrollY ?? 0,
    };

    return { blob, surface, snapshot, warnings };
  } finally {
    if (video) {
      try {
        video.pause?.();
        video.srcObject = null;
        video.remove();
      } catch {
        // Best-effort element cleanup.
      }
    }
    if (stream) {
      stopStreamTracks(stream);
    }
    if (restoreOverlay) {
      try {
        restoreOverlay();
      } catch {
        // Ensure CaptureHandle reset still runs.
      }
    }
    if (captureHandleConfigured && typeof mediaDevices?.setCaptureHandleConfig === 'function') {
      try {
        mediaDevices.setCaptureHandleConfig({
          handle: '',
          exposeOrigin: false,
          permittedOrigins: [],
        });
      } catch {
        // Best-effort reset.
      }
    }
  }
}
