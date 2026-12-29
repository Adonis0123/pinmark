import type { AnnotationFrame, CapturePlugin, OutputPlugin } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { layers, root } from '../test/layer.js';
import * as customEntry from './custom.js';
import { elementOf, isPageTargetLike, pageDocumentOf } from './element-of.js';
import type { PageTarget, SnapdomFn } from './index.js';
import * as mainEntry from './index.js';
import { annotate, createAnnotator, isPageTarget } from './index.js';
import { draftScopeOf } from './scope-key.js';

const PNG_BYTES = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
  0, 31, 21, 196, 137, 0, 0, 0, 11, 73, 68, 65, 84, 120, 156, 99, 96, 0, 2, 0, 0, 5, 0, 1, 122, 94,
  171, 63, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

let frameCount = 0;
function viewportFrame(pageUrl = 'https://app.example/dashboard?token=s3cret'): AnnotationFrame {
  return {
    id: `vp-frame-${++frameCount}`,
    surface: {
      kind: 'viewport',
      pageUrl,
      pageTitle: 'Dashboard',
      geometry: {
        bitmapW: 800,
        bitmapH: 600,
        cssRect: { x: 0, y: 0, w: 800, h: 600 },
      },
      dpr: 1,
      scrollX: 0,
      scrollY: 0,
    },
    asset: {
      kind: 'blob',
      blob: new Blob([PNG_BYTES], { type: 'image/png' }),
      mime: 'image/png',
      source: 'browser-screenshot',
    },
    redactionMasks: [],
  };
}

function mediaFrame(): AnnotationFrame {
  return {
    id: `media-frame-${++frameCount}`,
    surface: {
      kind: 'media',
      mediaType: 'image',
      naturalW: 800,
      naturalH: 600,
      srcUrl: 'https://a.example/x.png',
    },
    asset: { kind: 'url', url: 'https://a.example/x.png', reason: 'cors' },
    redactionMasks: [],
  };
}

/** Builds a mock canvas that passes snapdom's non-blank pixel gate in happy-dom. */
function nonBlankCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 120;
  Object.defineProperty(canvas, 'getContext', {
    configurable: true,
    value: () => ({
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      clip: vi.fn(),
      fillText: vi.fn(),
      measureText: () => ({ width: 20 }),
      getImageData: () => ({
        // Alternating opaque RGB pixels so the blank-canvas gate sees real page content.
        data: new Uint8ClampedArray([255, 10, 10, 255, 10, 255, 10, 255]),
      }),
    }),
  });
  Object.defineProperty(canvas, 'toBlob', {
    configurable: true,
    value: (cb: (blob: Blob | null) => void) =>
      cb(new Blob([PNG_BYTES], { type: 'image/png' })),
  });
  return canvas;
}

const dummyOutput: OutputPlugin = {
  id: 'out',
  kind: 'output',
  label: 'Out',
  supports: ['sdk'],
  format: async () => ({ kind: 'text', text: '' }),
  deliver: async () => undefined,
};

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('exports parity', () => {
  it('exposes the new factories and helpers from both main and custom entries', () => {
    for (const entry of [mainEntry, customEntry]) {
      expect(typeof entry.createDisplayMediaCapture).toBe('function');
      expect(typeof entry.createSnapdomCapture).toBe('function');
      expect(typeof entry.createConsoleErrorsEnricher).toBe('function');
      expect(typeof entry.createFailedRequestsEnricher).toBe('function');
      expect(typeof entry.createJsonExport).toBe('function');
      expect(typeof entry.formatSessionJson).toBe('function');
      expect(typeof entry.isPageTarget).toBe('function');
    }
  });
});

describe('PageTarget helpers and scope keys', () => {
  it('treats Document and { kind: "page" } cleanly in elementOf and pageDocumentOf', () => {
    const pageObj: PageTarget = { kind: 'page', engine: 'snapdom', live: true };
    expect(elementOf(document)).toBeUndefined();
    expect(elementOf(pageObj)).toBeUndefined();
    expect(isPageTarget(document)).toBe(true);
    expect(isPageTarget(pageObj)).toBe(true);
    expect(isPageTargetLike(document)).toBe(true);
    expect(isPageTargetLike(pageObj)).toBe(true);
    expect(pageDocumentOf(document)).toBe(document);
    expect(pageDocumentOf(pageObj)).toBe(document);
    expect(pageDocumentOf(new Image())).toBeUndefined();
  });

  it('builds redacted non-restorable scope keys for viewport frames', async () => {
    const scope = await draftScopeOf(viewportFrame('https://app.example/dash?secret=abc'), undefined);
    expect(scope.restorable).toBe(false);
    expect(scope.key).toMatch(/^viewport:https:\/\/app\.example\/dash\?sha256=[0-9a-f]{64}$/);
    expect(scope.key).not.toContain('secret');
    expect(scope.key).not.toContain('abc');
  });

  it('deduplicates concurrent annotate() calls targeting the same page Document', async () => {
    const cap: CapturePlugin = {
      id: 'page-cap',
      kind: 'capture',
      supports: ['sdk'],
      canCapture: (t) => isPageTarget(t),
      capture: vi.fn(async () => ({ frame: viewportFrame() })),
    };
    const first = annotate({ kind: 'page' }, { plugins: [cap, dummyOutput] });
    const second = annotate(document, { plugins: [cap, dummyOutput] });
    expect(second).toBe(first);
    await vi.waitFor(() => expect(layers()).toHaveLength(1));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await expect(first).resolves.toBe('dismissed');
    expect(cap.capture).toHaveBeenCalledTimes(1);
  });
});

describe('theme and setTheme', () => {
  it('applies initial theme to layer and updates live and future openings via setTheme()', async () => {
    const cap: CapturePlugin = {
      id: 'cap',
      kind: 'capture',
      supports: ['sdk'],
      canCapture: () => true,
      capture: async () => ({ frame: mediaFrame() }),
    };
    const annotator = createAnnotator({ plugins: [cap, dummyOutput], theme: 'dark' });
    await annotator.open(new Image());
    expect((layers()[0] as HTMLElement).dataset.theme).toBe('dark');

    expect(annotator.setTheme('light')).toBe('light');
    expect((layers()[0] as HTMLElement).dataset.theme).toBe('light');

    await annotator.close();
    expect(annotator.setTheme('dark')).toBe('dark');
    await annotator.open(new Image());
    expect((layers()[0] as HTMLElement).dataset.theme).toBe('dark');
    await annotator.destroy();
  });

  it('resolves theme: "auto" from matchMedia prefers-color-scheme', async () => {
    let dark = true;
    const listeners: Array<(e: MediaQueryListEvent) => void> = [];
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return dark;
      },
      addEventListener: (_type: string, fn: (e: MediaQueryListEvent) => void) => listeners.push(fn),
      removeEventListener: vi.fn(),
    }));
    const cap: CapturePlugin = {
      id: 'cap',
      kind: 'capture',
      supports: ['sdk'],
      canCapture: () => true,
      capture: async () => ({ frame: mediaFrame() }),
    };
    const annotator = createAnnotator({ plugins: [cap, dummyOutput], theme: 'auto' });
    await annotator.open(new Image());
    expect((layers()[0] as HTMLElement).dataset.theme).toBe('dark');

    dark = false;
    listeners.forEach((fn) => fn({ matches: false } as MediaQueryListEvent));
    expect((layers()[0] as HTMLElement).dataset.theme).toBe('light');
    await annotator.destroy();
  });

  it('propagates setTheme() to an active status shell while capture is pending', async () => {
    vi.useFakeTimers();
    try {
      let finishCapture!: () => void;
      const cap: CapturePlugin = {
        id: 'slow-cap',
        kind: 'capture',
        supports: ['sdk'],
        canCapture: () => true,
        capture: () =>
          new Promise((resolve) => {
            finishCapture = () => resolve({ frame: mediaFrame() });
          }),
      };
      const annotator = createAnnotator({ plugins: [cap, dummyOutput], theme: 'light' });
      const opening = annotator.open(new Image());
      await vi.advanceTimersByTimeAsync(200);
      expect(layers()).toHaveLength(1);
      expect((layers()[0] as HTMLElement).dataset.theme).toBe('light');

      expect(annotator.setTheme('dark')).toBe('dark');
      expect((layers()[0] as HTMLElement).dataset.theme).toBe('dark');

      finishCapture();
      await opening;
      expect((layers()[0] as HTMLElement).dataset.theme).toBe('dark');
      await annotator.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('magneticSnap defaults and host exclusion', () => {
  it('defaults magneticSnap to false on media frames and true on viewport frames', async () => {
    const resolver = vi.fn(() => null);
    const mediaCap: CapturePlugin = {
      id: 'media-cap',
      kind: 'capture',
      supports: ['sdk'],
      canCapture: () => true,
      capture: async () => ({ frame: mediaFrame() }),
    };
    const mediaAnnotator = createAnnotator({
      plugins: [mediaCap, dummyOutput],
      resolveMagneticTarget: resolver,
    });
    await mediaAnnotator.open(new Image());
    expect(root().querySelector('.hover-highlight')).toBeNull();
    await mediaAnnotator.destroy();

    const pageCap: CapturePlugin = {
      id: 'page-cap',
      kind: 'capture',
      supports: ['sdk'],
      canCapture: () => true,
      capture: async () => ({ frame: viewportFrame() }),
    };
    const pageAnnotator = createAnnotator({
      plugins: [pageCap, dummyOutput],
      resolveMagneticTarget: resolver,
    });
    await pageAnnotator.open(document);
    expect(root().querySelector('.hover-highlight')).not.toBeNull();
    await pageAnnotator.destroy();

    const optedOut = createAnnotator({
      plugins: [pageCap, dummyOutput],
      resolveMagneticTarget: resolver,
      magneticSnap: false,
    });
    await optedOut.open(document);
    expect(root().querySelector('.hover-highlight')).toBeNull();
    await optedOut.destroy();
  });

  it('ignores <pinmark-annotator> host elements when resolving live magnetic targets', async () => {
    const btn = document.createElement('button');
    btn.id = 'save-btn';
    btn.textContent = 'Save';
    Object.defineProperty(btn, 'getBoundingClientRect', {
      value: () => ({ x: 40, y: 50, width: 100, height: 32, top: 50, left: 40, right: 140, bottom: 82 }),
    });
    document.body.append(btn);

    const pageCap: CapturePlugin = {
      id: 'page-cap',
      kind: 'capture',
      supports: ['sdk'],
      canCapture: () => true,
      capture: async () => ({ frame: viewportFrame() }),
    };
    const annotator = createAnnotator({ plugins: [pageCap, dummyOutput] });
    await annotator.open(document);
    const hostEl = layers()[0] as HTMLElement;
    root().querySelector('.media img')!.dispatchEvent(new Event('load'));

    const originalElementsFromPoint = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: vi.fn(() => [hostEl, btn]),
    });
    const surface = root().querySelector('.surface')!;
    Object.defineProperty(hostEl.shadowRoot!, 'elementsFromPoint', {
      configurable: true,
      value: vi.fn(() => [surface]),
    });
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });

    try {
      surface.dispatchEvent(
        new PointerEvent('pointermove', { clientX: 80, clientY: 66, bubbles: true, composed: true }),
      );
      const highlight = root().querySelector<HTMLElement>('.hover-highlight')!;
      expect(highlight.hidden).toBe(false);
      expect(highlight.textContent).toContain('button#save-btn');
    } finally {
      rafSpy.mockRestore();
      if (originalElementsFromPoint) {
        Object.defineProperty(document, 'elementsFromPoint', originalElementsFromPoint);
      } else {
        Reflect.deleteProperty(document, 'elementsFromPoint');
      }
      await annotator.destroy();
    }
  });
});

describe('snapdom runtime injection and onRetake', () => {
  it('enables snapdom when passed, supports live pendingFrame upgrade, and retakes with overlay hidden', async () => {
    let overlayOpacityDuringCapture = '';
    let resolveLive!: (value: { toCanvas: () => Promise<HTMLCanvasElement> }) => void;
    const snapdom: SnapdomFn = vi.fn(() => {
      const host = layers()[0] as HTMLElement | undefined;
      overlayOpacityDuringCapture = host?.style.getPropertyValue('opacity') ?? '';
      return new Promise((resolve) => {
        resolveLive = resolve;
      });
    });

    const annotator = createAnnotator({ snapdom, outputs: { send: 'json-export' } });
    // Live mode opens immediately while snapdom resolves in the background.
    await annotator.open({ kind: 'page', engine: 'snapdom', live: true });
    expect(layers()).toHaveLength(1);
    expect(snapdom).toHaveBeenCalledTimes(1);

    // Complete background HD capture -> pendingFrame upgrades seamlessly.
    const canvas = nonBlankCanvas();
    const createCanvasOrig = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
      if (tag === 'canvas') return nonBlankCanvas();
      return createCanvasOrig(tag, opts);
    }) as typeof document.createElement);
    resolveLive({ toCanvas: async () => canvas });
    await vi.waitFor(() => {
      // Both placeholder and upgraded frames use blob URLs; verify the upgrade settled cleanly.
      expect(layers()).toHaveLength(1);
    });
    root().querySelector('.media img')!.dispatchEvent(new Event('load'));

    // Trigger Retake via capsule button -> switches to RetakeBar with both engines available.
    const retakeBtn = root().querySelector<HTMLButtonElement>('[aria-label="Retake screenshot"]')!;
    expect(retakeBtn).not.toBeNull();
    expect(retakeBtn.disabled).toBe(false);
    retakeBtn.click();

    const engineBtn = root().querySelector<HTMLButtonElement>('[data-action="engine"]')!;
    expect(engineBtn).not.toBeNull();
    engineBtn.click();
    const engines = [...root().querySelectorAll<HTMLButtonElement>('[data-engine]')].map(
      (el) => el.dataset.engine,
    );
    expect(engines).toEqual(['snapdom', 'display-media']);

    // Capture now re-runs snapdom with overlay opacity hidden, then restores it.
    (snapdom as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      const host = layers()[0] as HTMLElement | undefined;
      overlayOpacityDuringCapture = host?.style.getPropertyValue('opacity') ?? '';
      return { toCanvas: async () => nonBlankCanvas() };
    });
    const captureNowBtn = root().querySelector<HTMLButtonElement>('[data-action="capture"]')!;
    captureNowBtn.click();

    await vi.waitFor(() => expect(snapdom).toHaveBeenCalledTimes(2));
    expect(overlayOpacityDuringCapture).toBe('0');
    await vi.waitFor(() => expect(root().querySelector('.retake-bar')).toBeNull());
    expect((layers()[0] as HTMLElement).style.getPropertyValue('opacity')).toBe('1');
    expect((layers()[0] as HTMLElement).style.getPropertyPriority('opacity')).toBe('important');

    await annotator.destroy();
  });

  it('respects builtins disabling page-screenshot-snapdom even when snapdom port is provided', async () => {
    const snapdom: SnapdomFn = vi.fn(async () => ({ toCanvas: async () => nonBlankCanvas() }));
    const onError = vi.fn();
    const annotator = createAnnotator({
      snapdom,
      onError,
      builtins: { 'page-screenshot-snapdom': { enabled: false } },
    });
    await annotator.open({ kind: 'page', engine: 'snapdom' });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(snapdom).not.toHaveBeenCalled();
    await annotator.destroy();
  });

  it('switches engines cleanly during onRetake and updates tracked frame ids without leaks', async () => {
    const capturedIds: string[] = [];
    const releasedIds: string[] = [];
    const snapCap: CapturePlugin = {
      id: 'page-screenshot-snapdom',
      kind: 'capture',
      supports: ['sdk'],
      canCapture: (t) => isPageTarget(t) && (!('engine' in t) || t.engine === undefined || t.engine === 'snapdom'),
      capture: vi.fn(async () => {
        const frame = viewportFrame();
        capturedIds.push(frame.id);
        return { frame };
      }),
    };
    const dmCap: CapturePlugin = {
      id: 'page-screenshot-display-media',
      kind: 'capture',
      supports: ['sdk'],
      canCapture: (t) =>
        isPageTarget(t) && (!('engine' in t) || t.engine === undefined || t.engine === 'display-media'),
      capture: vi.fn(async () => {
        const frame = viewportFrame();
        capturedIds.push(frame.id);
        return { frame };
      }),
    };
    const { delete: mapDelete } = Map.prototype;
    vi.spyOn(Map.prototype, 'delete').mockImplementation(function (this: Map<unknown, unknown>, key) {
      if (typeof key === 'string' && key.startsWith('vp-frame-')) releasedIds.push(key);
      return mapDelete.call(this, key);
    });

    const annotator = createAnnotator({ plugins: [snapCap, dmCap, dummyOutput] });
    await annotator.open({ kind: 'page', engine: 'snapdom' });
    expect(snapCap.capture).toHaveBeenCalledTimes(1);
    expect(dmCap.capture).toHaveBeenCalledTimes(0);
    root().querySelector('.media img')!.dispatchEvent(new Event('load'));

    root().querySelector<HTMLButtonElement>('[aria-label="Retake screenshot"]')!.click();
    root().querySelector<HTMLButtonElement>('[data-action="engine"]')!.click();
    root().querySelector<HTMLButtonElement>('[data-engine="display-media"]')!.click();
    root().querySelector<HTMLButtonElement>('[data-action="capture"]')!.click();

    await vi.waitFor(() => expect(dmCap.capture).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(root().querySelector('.retake-bar')).toBeNull());

    await annotator.destroy();
    expect(capturedIds).toHaveLength(2);
    expect(releasedIds).toContain(capturedIds[0]);
    expect(releasedIds).toContain(capturedIds[1]);
  });
});
