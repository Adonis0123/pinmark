import { ImageUnreadableError } from '@ua/browser';
import type {
  AnnotationSession,
  AnnotatorPlugin,
  EnvContext,
  ImageAsset,
  ImageCompositor,
  PluginHost,
  RedactionMaskRect,
} from '@ua/core';
import { addItem, createPluginHost, createSession } from '@ua/core';
import { vi } from 'vitest';
import type { ClipboardPort } from '../src/index.js';

export const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
export const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 7, 0x4a, 0x46, 255, 0, 128]);

export const never = new AbortController().signal;

export const blobAsset = (bytes = PNG_BYTES, mime = 'image/png'): ImageAsset => ({
  kind: 'blob',
  blob: new Blob([bytes], { type: mime }),
  mime,
  source: 'original-media',
});
export const linkAsset: ImageAsset = {
  kind: 'url',
  url: 'https://cdn.example.com/a.jpg',
  reason: 'cors',
};

export const ENV: EnvContext = {
  browser: { name: 'Chrome', version: '159' },
  os: { name: 'macOS', platform: 'MacIntel' },
  language: 'zh-CN',
  timeZone: 'Asia/Shanghai',
  viewport: { w: 1440, h: 862 },
  screen: { w: 1920, h: 1080 },
  dpr: 2,
  url: 'https://example.com/list',
  title: 'PAGE-TITLE',
};

export function mediaSession(
  asset: ImageAsset = blobAsset(),
  redactionMasks: RedactionMaskRect[] = [],
): AnnotationSession {
  return createSession({
    scopeKey: 'demo',
    frame: {
      id: 'f1',
      surface: { kind: 'media', mediaType: 'image', naturalW: 100, naturalH: 50 },
      asset,
      redactionMasks,
    },
  });
}

export const pinned = (session: AnnotationSession, comment = '换个被子'): AnnotationSession =>
  addItem(session, { shape: { kind: 'pin', pointPct: { x: 83, y: 84.9 } }, comment });

/** Fails on linked images like the real one, which has no pixels to draw. */
export function fakeCompositor() {
  const draw = (label: string) =>
    vi.fn(async ({ asset }: { asset: ImageAsset }) => {
      if (asset.kind === 'url') throw new ImageUnreadableError(asset.reason);
      return new Blob([label], { type: 'image/png' });
    });
  return { redact: draw('redacted'), annotate: draw('annotated'), crop: draw('crop') } satisfies ImageCompositor;
}

export function fakeClipboard() {
  return {
    writeText: vi.fn<ClipboardPort['writeText']>(async () => undefined),
    writePng: vi.fn<ClipboardPort['writePng']>(async () => undefined),
  };
}

export async function hostWith(
  plugins: AnnotatorPlugin[],
  compositor: ImageCompositor | undefined = fakeCompositor(),
): Promise<PluginHost> {
  const host = createPluginHost({ host: 'sdk', plugins, ...(compositor && { compositor }) });
  const { failed } = await host.setup();
  if (failed[0]) throw failed[0];
  return host;
}

export const bytesOf = async (blob: Blob) => [...new Uint8Array(await blob.arrayBuffer())];
