import { ImageUnreadableError } from '@ua/browser';
import type { OutputPlugin } from '@ua/core';
import { createBrowserClipboard, fetchImageWithCors, saveWithAnchor } from './browser-io.js';
import { EMPTY_SCHEMA } from './config-schema.js';
import { definePluginMeta, named, pluginBase } from './meta.js';
import {
  assertDrawn,
  carrying,
  cleanAsset,
  delivering,
  optionalImage,
  outputFailure,
  savingAttachments,
} from './output-shared.js';
import { createPixelResolver } from './pixels.js';
import type { ClipboardPort, PixelResolver, SaveFile } from './ports.js';

export const imageEditPromptMeta = definePluginMeta({
  id: 'image-edit-prompt',
  kind: 'output',
  ...named(
    { en: 'Image editing prompt', zh: '修图提示词' },
    {
      en: 'Copies an image editing prompt with positions in percent. Reference images are saved as files. The original image is not encoded again.',
      zh: '复制带百分比坐标的修图提示词，参考图存成文件。原图保持原始文件，不重新编码。',
    },
  ),
  supports: ['sdk', 'extension'],
  capabilities: ['read:clean-image', 'read:redacted-image'],
  defaultEnabled: true,
  status: 'ready',
  configSchema: EMPTY_SCHEMA,
});

/** The payload also carries the original image, for the host to show, attach or upload. */
export function createImageEditPrompt(
  options: { clipboard?: ClipboardPort; pixels?: PixelResolver; saveFile?: SaveFile } = {},
): OutputPlugin & { readonly id: 'image-edit-prompt' } {
  const clipboard = options.clipboard ?? createBrowserClipboard();
  const pixels = options.pixels ?? createPixelResolver(fetchImageWithCors);
  const saveFile = options.saveFile ?? saveWithAnchor;
  const { id } = imageEditPromptMeta;
  /** Why the last picture is missing. The payload has no field for it. */
  let imageError: unknown;
  return {
    ...pluginBase(imageEditPromptMeta),
    kind: 'output',
    label: imageEditPromptMeta.label,
    labels: imageEditPromptMeta.labels,
    async format(session, { itemIds, signal }, helpers) {
      const text = helpers.text.formatImageEditPrompt(session, { itemIds });
      const image = await optionalImage(
        () => cleanAsset(session, helpers, pixels, signal),
        signal,
      );
      const asset = 'value' in image ? image.value : undefined;
      if ('error' in image) imageError = image.error;
      else imageError = asset?.kind === 'url' ? new ImageUnreadableError(asset.reason) : undefined;
      return {
        kind: 'bundle',
        text,
        ...(asset && { cleanAsset: asset }),
        ...carrying(helpers.attachments),
      };
    },
    outgoing(payload) {
      if (payload.kind !== 'bundle') return payload;
      assertDrawn(id, imageError);
      const { text, attachments } = payload;
      return attachments ? { kind: 'bundle', text, attachments } : { kind: 'text', text };
    },
    imageProblem: () => imageError,
    delivery: () => 'clipboard',
    async deliver(payload) {
      if (payload.kind !== 'bundle') throw outputFailure(id, 'Expected a text bundle');
      const reason = { en: 'The prompt could not be copied', zh: '提示词没有写进剪贴板' };
      await delivering(id, reason, clipboard.writeText(payload.text));
      // Afterwards, so that trying again after a refused copy does not save the files twice.
      await savingAttachments(id, saveFile, payload.attachments);
    },
  };
}
