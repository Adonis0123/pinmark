import type { AnnotationSession, BBoxPct, OutputPlugin } from '@ua/core';
import { createBrowserClipboard, saveWithAnchor } from './browser-io.js';
import type { PluginConfig } from './config-schema.js';
import { definePluginMeta, named, pluginBase } from './meta.js';
import {
  delivering,
  effectiveMime,
  failure,
  IMAGE_NOT_COPIED,
  outputFailure,
  pngFilename,
  saving,
  WHOLE_IMAGE,
} from './output-shared.js';
import type { ClipboardPort, SaveFile } from './ports.js';

type ScreenshotAction = 'copy-png' | 'download';

export const screenshotExportMeta = definePluginMeta({
  id: 'screenshot-export',
  kind: 'output',
  ...named(
    { en: 'Screenshot only', zh: '纯截图' },
    {
      en: 'Copies or downloads a PNG without text, of the whole picture or a selected area.',
      zh: '不带文字，直接复制或下载 PNG，也可以只导出框选的区域。',
    },
  ),
  supports: ['sdk', 'extension'],
  capabilities: ['read:clean-image', 'read:redacted-image'],
  defaultEnabled: true,
  status: 'ready',
  configSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        title: '默认动作',
        description: '界面没有指定动作时用这一项。',
        default: 'copy-png',
        enum: ['copy-png', 'download'],
        enumTitles: ['复制 PNG', '下载 PNG'],
      },
    },
  },
});

export type ScreenshotReceipt = { action: ScreenshotAction; filename?: string };

/**
 * Exactly one box means "this area", anything else the whole picture. Callers that want the whole
 * picture of an annotated session pass it without its items.
 */
function framedRegion(
  { items }: Readonly<AnnotationSession>,
  itemIds: readonly string[] | undefined,
): BBoxPct | undefined {
  const [only, ...others] = itemIds ? items.filter(({ id }) => itemIds.includes(id)) : items;
  return only?.shape.kind === 'box' && others.length === 0 ? only.shape.bboxPct : undefined;
}

export function createScreenshotExport(
  options: {
    clipboard?: ClipboardPort;
    saveFile?: SaveFile;
    chooseAction?: () => string | undefined;
    config?: PluginConfig;
    now?: () => number;
  } = {},
): OutputPlugin<ScreenshotReceipt> & { readonly id: 'screenshot-export' } {
  const { id } = screenshotExportMeta;
  const clipboard = options.clipboard ?? createBrowserClipboard();
  const saveFile = options.saveFile ?? saveWithAnchor;
  const now = options.now ?? Date.now;
  const nextAction = (): ScreenshotAction =>
    (options.chooseAction?.() ?? options.config?.action) === 'download' ? 'download' : 'copy-png';

  return {
    ...pluginBase(screenshotExportMeta),
    kind: 'output',
    label: screenshotExportMeta.label,
    labels: screenshotExportMeta.labels,
    async format(session, { itemIds, signal }, { images }) {
      const region = framedRegion(session, itemIds);
      const filename = pngFilename(now());
      try {
        if (!region) {
          const image = await images.outputAsset();
          if (image.kind === 'blob' && effectiveMime(image) === 'image/png') {
            return { kind: 'image', image, filename };
          }
        }
        // Drawing the whole picture again also turns JPEG and WebP into the PNG promised here.
        const blob = await images.crop(region ?? WHOLE_IMAGE);
        const source = session.frames[0]?.asset;
        return {
          kind: 'image',
          image: {
            kind: 'blob',
            blob,
            mime: 'image/png',
            source: source?.kind === 'blob' ? source.source : 'original-media',
          },
          filename,
        };
      } catch (cause) {
        signal.throwIfAborted();
        const reason = {
          en: 'No screenshot: the pixels of this picture cannot be read',
          zh: '没有截图：读取不到这张图的内容',
        };
        throw failure(reason, id, 'format', cause);
      }
    },
    delivery: () => (nextAction() === 'download' ? 'download' : 'clipboard'),
    async deliver(payload) {
      if (payload.kind !== 'image' || payload.image.kind !== 'blob') {
        throw outputFailure(id, 'Expected a PNG image');
      }
      const { blob } = payload.image;
      if (nextAction() === 'download') {
        await saving(id, () => saveFile(blob, payload.filename));
        return { action: 'download', filename: payload.filename };
      }
      // `ClipboardItem` rejects a blob whose own type is not exactly image/png.
      const png = blob.type === 'image/png' ? blob : new Blob([blob], { type: 'image/png' });
      await delivering(id, IMAGE_NOT_COPIED, clipboard.writePng(png));
      return { action: 'copy-png' };
    },
  };
}
