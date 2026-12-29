// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installLayout, render, setWindow } from '../../test/dom-fixture.js';
import { captureDisplayMediaViewport } from './display-media.js';

type FakeCanvasRecord = {
  width: number;
  height: number;
  drawArgs: number[];
};

let recordedCanvases: FakeCanvasRecord[] = [];

class FakeOffscreenCanvas {
  readonly record: FakeCanvasRecord;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.record = { width, height, drawArgs: [] };
    recordedCanvases.push(this.record);
  }
  getContext() {
    return {
      drawImage: (_source: unknown, ...args: number[]) => {
        this.record.drawArgs = args;
      },
    };
  }
  async convertToBlob({ type }: { type: string }) {
    return new Blob([new Uint8Array([137, 80, 78, 71])], { type });
  }
}

function makeFakeStream(options: {
  handle?: string | null;
  withCaptureHandle?: boolean;
  displaySurface?: string;
  videoWidth?: number;
  videoHeight?: number;
  extraTracks?: Array<{ kind: string; stop: ReturnType<typeof vi.fn> }>;
} = {}) {
  const stop = vi.fn();
  const track = {
    kind: 'video',
    stop,
    getCaptureHandle:
      options.handle !== undefined
        ? () => (options.handle === null ? null : { handle: options.handle })
        : options.withCaptureHandle
          ? () => ({})
          : undefined,
    getSettings: () => ({
      width: options.videoWidth ?? 1000,
      height: options.videoHeight ?? 500,
      ...(options.displaySurface !== undefined && { displaySurface: options.displaySurface }),
    }),
  };
  const allTracks = [track, ...(options.extraTracks ?? [])];
  const stream = {
    getVideoTracks: () => [track],
    getTracks: () => allTracks,
  } as unknown as MediaStream;
  return { stream, track, stop };
}

function stubVideoPlayback(dimensions: { width: number; height: number; withRvfc?: boolean }) {
  const origCreateElement = document.createElement.bind(document);
  return vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
    const el = origCreateElement(tagName);
    if (tagName.toLowerCase() === 'video') {
      let currentSrcObject: MediaProvider | null = null;
      Object.defineProperty(el, 'srcObject', {
        get: () => currentSrcObject,
        set: (val: MediaProvider | null) => {
          currentSrcObject = val;
        },
        configurable: true,
      });
      Object.defineProperty(el, 'videoWidth', { value: dimensions.width, configurable: true });
      Object.defineProperty(el, 'videoHeight', { value: dimensions.height, configurable: true });
      Object.defineProperty(el, 'readyState', { value: 4, configurable: true });
      Object.defineProperty(el, 'play', { value: vi.fn(async () => undefined), configurable: true });
      Object.defineProperty(el, 'pause', { value: vi.fn(), configurable: true });
      if (dimensions.withRvfc) {
        Object.defineProperty(el, 'requestVideoFrameCallback', {
          value: (cb: (now: number, meta: unknown) => void) => {
            setTimeout(() => cb(16, {}), 0);
            return 1;
          },
          configurable: true,
        });
      }
    }
    return el;
  }) as typeof document.createElement);
}

beforeEach(() => {
  recordedCanvases = [];
  installLayout();
  render('<button data-rect="10,10,120,40">Save</button>');
  setWindow({ devicePixelRatio: 1 });
  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    setTimeout(() => cb(16), 0);
    return 1;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('captureDisplayMediaViewport', () => {
  it('captures current tab with ephemeral CaptureHandle, hides overlay post-consent, and cleans up tracks', async () => {
    const events: string[] = [];
    let configuredHandle = '';
    const setCaptureHandleConfig = vi.fn((cfg: { handle: string }) => {
      configuredHandle = cfg.handle;
    });
    Object.defineProperty(window.navigator, 'mediaDevices', {
      value: { setCaptureHandleConfig },
      configurable: true,
    });
    stubVideoPlayback({ width: 1000, height: 500, withRvfc: true });

    const { stream, stop } = makeFakeStream({ videoWidth: 1000, videoHeight: 500 });
    const track = stream.getVideoTracks()[0] as unknown as {
      getCaptureHandle: () => { handle: string };
    };
    track.getCaptureHandle = () => ({ handle: configuredHandle });

    const getDisplayMedia = vi.fn(async (constraints?: MediaStreamConstraints) => {
      events.push('getDisplayMedia');
      expect(constraints).toMatchObject({
        audio: false,
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
        surfaceSwitching: 'exclude',
      });
      return stream;
    });

    const restore = vi.fn(() => events.push('restoreOverlay'));
    const hideOverlay = vi.fn(() => {
      events.push('hideOverlay');
      return restore;
    });

    const out = await captureDisplayMediaViewport({
      document,
      getDisplayMedia,
      hideOverlay,
    });

    expect(out.blob.type).toBe('image/png');
    expect(out.surface).toMatchObject({
      kind: 'viewport',
      geometry: { bitmapW: 1000, bitmapH: 500, cssRect: { x: 0, y: 0, w: 1000, h: 500 } },
      dpr: 1,
    });
    expect(out.warnings).toEqual([]);
    expect(out.snapshot.stale).toBe(false);
    expect(events).toEqual(['getDisplayMedia', 'hideOverlay', 'restoreOverlay']);
    expect(stop).toHaveBeenCalledOnce();
    // Configured non-empty handle before consent, then reset to empty handle in finally.
    expect(setCaptureHandleConfig).toHaveBeenCalledTimes(2);
    expect(setCaptureHandleConfig.mock.calls[0]![0].handle).not.toBe('');
    expect(setCaptureHandleConfig.mock.calls[1]![0].handle).toBe('');
  });

  it('rejects wrong-tab capture with bilingual wordings, stops tracks, and skips overlay hiding', async () => {
    const setCaptureHandleConfig = vi.fn();
    Object.defineProperty(window.navigator, 'mediaDevices', {
      value: { setCaptureHandleConfig },
      configurable: true,
    });
    const { stream, stop } = makeFakeStream({ handle: 'different-tab-handle' });
    const hideOverlay = vi.fn(() => vi.fn());

    const error = await captureDisplayMediaViewport({
      document,
      getDisplayMedia: vi.fn(async () => stream),
      hideOverlay,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      code: 'CAPTURE_WRONG_TAB',
      canRetry: true,
      wordings: {
        en: 'Select the current tab to capture this page',
        zh: '请选择当前标签页进行截屏',
      },
    });
    expect(stop).toHaveBeenCalledOnce();
    expect(hideOverlay).not.toHaveBeenCalled();
    expect(setCaptureHandleConfig).toHaveBeenCalledTimes(2);
  });

  it('crops the scrollbar gutter when video matches outer viewport, without double-cropping inner video', async () => {
    setWindow({ innerWidth: 1000, innerHeight: 500, devicePixelRatio: 2 });
    Object.defineProperty(document.documentElement, 'clientWidth', {
      value: 985,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, 'clientHeight', {
      value: 500,
      configurable: true,
    });

    // Case 1: video includes scrollbar gutter (2000x1000 at 2x DPR).
    stubVideoPlayback({ width: 2000, height: 1000 });
    const first = makeFakeStream({ videoWidth: 2000, videoHeight: 1000 });
    const cropped = await captureDisplayMediaViewport({
      document,
      getDisplayMedia: vi.fn(async () => first.stream),
    });
    expect(cropped.surface.geometry).toEqual({
      bitmapW: 1970,
      bitmapH: 1000,
      cssRect: { x: 0, y: 0, w: 985, h: 500 },
    });
    expect(recordedCanvases[0]).toEqual({
      width: 1970,
      height: 1000,
      drawArgs: [0, 0, 1970, 1000, 0, 0, 1970, 1000],
    });
    expect(first.stop).toHaveBeenCalledOnce();

    // Case 2: video already excludes scrollbar gutter (1970x1000 at 2x DPR) -> no double crop.
    vi.restoreAllMocks();
    installLayout();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      setTimeout(() => cb(16), 0);
      return 1;
    });
    stubVideoPlayback({ width: 1970, height: 1000 });
    const second = makeFakeStream({ videoWidth: 1970, videoHeight: 1000 });
    const uncropped = await captureDisplayMediaViewport({
      document,
      getDisplayMedia: vi.fn(async () => second.stream),
    });
    expect(uncropped.surface.geometry).toEqual({
      bitmapW: 1970,
      bitmapH: 1000,
      cssRect: { x: 0, y: 0, w: 985, h: 500 },
    });
    expect(second.stop).toHaveBeenCalledOnce();
  });

  it('always restores overlay and stops tracks when aborted or failing, and reports drift warnings', async () => {
    stubVideoPlayback({ width: 1000, height: 500 });
    const { stream, stop } = makeFakeStream();
    const restore = vi.fn();
    const controller = new AbortController();

    const pending = captureDisplayMediaViewport({
      document,
      getDisplayMedia: vi.fn(async () => {
        setTimeout(() => controller.abort(new Error('user-cancel')), 0);
        return stream;
      }),
      hideOverlay: () => restore,
      signal: controller.signal,
    });

    await expect(pending).rejects.toThrow('user-cancel');
    expect(stop).toHaveBeenCalledOnce();
    expect(restore).toHaveBeenCalledOnce();

    // Drift detection when scroll changes mid-capture.
    const driftStream = makeFakeStream();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      setWindow({ scrollY: 120 });
      setTimeout(() => cb(16), 0);
      return 1;
    });
    const drifted = await captureDisplayMediaViewport({
      document,
      getDisplayMedia: vi.fn(async () => driftStream.stream),
    });
    expect(drifted.snapshot.stale).toBe(true);
    expect(drifted.warnings).toHaveLength(1);
    expect(driftStream.stop).toHaveBeenCalledOnce();
  });

  it('throws a bilingual error when getDisplayMedia is unavailable', async () => {
    Object.defineProperty(window.navigator, 'mediaDevices', {
      value: undefined,
      configurable: true,
    });
    await expect(captureDisplayMediaViewport({ document })).rejects.toMatchObject({
      code: 'CAPTURE_UNSUPPORTED',
      wordings: {
        en: expect.stringContaining('not supported'),
        zh: expect.stringContaining('不支持'),
      },
    });
  });

  it('stops all tracks if getDisplayMedia resolves after the signal aborts', async () => {
    const controller = new AbortController();
    let resolveDisplayMedia!: (stream: MediaStream) => void;
    const getDisplayMedia = vi.fn(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveDisplayMedia = resolve;
        }),
    );

    const pending = captureDisplayMediaViewport({
      document,
      getDisplayMedia,
      signal: controller.signal,
    });

    controller.abort(new Error('picker-cancelled'));
    await expect(pending).rejects.toThrow('picker-cancelled');

    const audioStop = vi.fn();
    const { stream, stop: videoStop } = makeFakeStream({
      extraTracks: [{ kind: 'audio', stop: audioStop }],
    });
    resolveDisplayMedia(stream);
    await Promise.resolve();
    await Promise.resolve();

    expect(videoStop).toHaveBeenCalledOnce();
    expect(audioStop).toHaveBeenCalledOnce();
  });

  it('rejects null or missing CaptureHandle when CaptureHandle is supported and configured', async () => {
    const setCaptureHandleConfig = vi.fn();
    Object.defineProperty(window.navigator, 'mediaDevices', {
      value: { setCaptureHandleConfig },
      configurable: true,
    });

    for (const fake of [
      makeFakeStream({ handle: null }),
      makeFakeStream({ withCaptureHandle: true }),
    ]) {
      const hideOverlay = vi.fn(() => vi.fn());
      await expect(
        captureDisplayMediaViewport({
          document,
          getDisplayMedia: vi.fn(async () => fake.stream),
          hideOverlay,
        }),
      ).rejects.toMatchObject({
        code: 'CAPTURE_WRONG_TAB',
        canRetry: true,
      });
      expect(fake.stop).toHaveBeenCalledOnce();
      expect(hideOverlay).not.toHaveBeenCalled();
    }
  });

  it('rejects non-browser displaySurface (window/monitor) and accepts browser surface', async () => {
    Object.defineProperty(window.navigator, 'mediaDevices', {
      value: {},
      configurable: true,
    });

    for (const surface of ['window', 'monitor'] as const) {
      const { stream, stop } = makeFakeStream({ displaySurface: surface });
      const hideOverlay = vi.fn(() => vi.fn());
      await expect(
        captureDisplayMediaViewport({
          document,
          getDisplayMedia: vi.fn(async () => stream),
          hideOverlay,
        }),
      ).rejects.toMatchObject({
        code: 'CAPTURE_WRONG_TAB',
        canRetry: true,
      });
      expect(stop).toHaveBeenCalledOnce();
      expect(hideOverlay).not.toHaveBeenCalled();
    }

    stubVideoPlayback({ width: 1000, height: 500 });
    const browserFake = makeFakeStream({ displaySurface: 'browser' });
    const out = await captureDisplayMediaViewport({
      document,
      getDisplayMedia: vi.fn(async () => browserFake.stream),
    });
    expect(out.surface.kind).toBe('viewport');
    expect(browserFake.stop).toHaveBeenCalledOnce();
  });
});
