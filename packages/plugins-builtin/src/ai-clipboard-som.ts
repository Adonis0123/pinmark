import type { OutputPlugin } from '@ua/core';
import { createBrowserClipboard, saveWithAnchor } from './browser-io.js';
import type { PluginConfig } from './config-schema.js';
import { definePluginMeta, named, pluginBase } from './meta.js';
import {
  assertDrawn,
  carrying,
  delivering,
  IMAGE_NOT_COPIED,
  noPicture,
  optionalImage,
  outputFailure,
  pngFilename,
  saving,
  savingAttachments,
  TEXT_NOT_COPIED,
} from './output-shared.js';
import type { ClipboardAction, ClipboardPort, SaveFile } from './ports.js';

const ACTIONS = ['copy-text', 'copy-png', 'download'] as const satisfies readonly [
  ClipboardAction,
  ...ClipboardAction[],
];

export const aiClipboardSomMeta = definePluginMeta({
  id: 'ai-clipboard-som',
  kind: 'output',
  ...named(
    { en: 'Numbered image and text for AI', zh: '给 AI 的标号图和文字' },
    {
      en: 'Makes a numbered screenshot and Markdown that keeps your annotations, page data and environment apart. Reference images are saved as files.',
      zh: '生成带编号的截图，以及分区的 Markdown：你的标注、网页数据和环境信息分开写。参考图存成文件。',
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
        default: 'copy-text',
        enum: ACTIONS,
        enumTitles: ['先复制文字，再复制标号图', '先复制标号图（PNG），再复制文字', '下载 PNG，并复制带文件名的文字'],
      },
    },
  },
});

export type ClipboardReceipt = { action: ClipboardAction; filename?: string };

export function createAiClipboardSom(
  options: {
    clipboard?: ClipboardPort;
    saveFile?: SaveFile;
    /** Read synchronously when delivering. Undefined falls back to the configured action. */
    chooseAction?: () => ClipboardAction | undefined;
    config?: PluginConfig;
    now?: () => number;
  } = {},
): OutputPlugin<ClipboardReceipt> & { readonly id: 'ai-clipboard-som' } {
  const { id } = aiClipboardSomMeta;
  const clipboard = options.clipboard ?? createBrowserClipboard();
  const saveFile = options.saveFile ?? saveWithAnchor;
  const now = options.now ?? Date.now;
  const configured = ACTIONS.find((action) => action === options.config?.action) ?? 'copy-text';
  const nextAction = () => options.chooseAction?.() ?? configured;
  /** Why the last picture is missing. The payload has no field for it. */
  let imageError: unknown;

  return {
    ...pluginBase(aiClipboardSomMeta),
    kind: 'output',
    label: aiClipboardSomMeta.label,
    labels: aiClipboardSomMeta.labels,
    async format(session, { itemIds, signal }, { text, images, attachments }) {
      const markdown = text.formatAnnotatedMarkdown(session, { itemIds });
      const image = await optionalImage(() => images.annotated(), signal);
      imageError = 'error' in image ? image.error : undefined;
      return {
        kind: 'bundle',
        text: markdown,
        ...('value' in image && { annotatedPng: image.value }),
        ...carrying(attachments),
      };
    },
    outgoing(payload) {
      if (payload.kind !== 'bundle') return payload;
      assertDrawn(id, imageError);
      const { text, annotatedPng, attachments } = payload;
      const action = nextAction();
      // Said before the user confirms: these two cannot do anything useful without the picture.
      if (action !== 'copy-text' && !annotatedPng) throw noPicture(id, imageError);
      if (action === 'copy-png') return { kind: 'bundle', text: '', annotatedPng };
      if (action === 'copy-text') {
        return attachments ? { kind: 'bundle', text, attachments } : { kind: 'text', text };
      }
      return { kind: 'bundle', text, annotatedPng, ...carrying(attachments) };
    },
    imageProblem: () => imageError,
    delivery: () => (nextAction() === 'download' ? 'clipboard-and-download' : 'clipboard'),
    // Every write starts before the first await, while the click still counts as user activation.
    async deliver(payload) {
      if (payload.kind !== 'bundle') throw outputFailure(id, 'Expected a text and image bundle');
      const { text, annotatedPng, attachments } = payload;
      const action = nextAction();
      if (action === 'copy-text') {
        await delivering(id, TEXT_NOT_COPIED, clipboard.writeText(text));
        await savingAttachments(id, saveFile, attachments);
        return { action };
      }
      if (!annotatedPng) {
        const reason = {
          en: 'No numbered image: the pixels of this picture cannot be read. Copy the text instead',
          zh: '没有标号图：读取不到这张图的内容，请改为复制文字',
        };
        throw outputFailure(id, reason, imageError);
      }
      if (action === 'copy-png') {
        await delivering(id, IMAGE_NOT_COPIED, clipboard.writePng(annotatedPng));
        return { action };
      }
      const filename = pngFilename(now());
      // Pages never learn the download folder, so the text can only name the file.
      const copied = clipboard.writeText(`${text}\n\nImage file: ${filename}`);
      await Promise.all([
        delivering(id, TEXT_NOT_COPIED, copied),
        saving(id, () => saveFile(annotatedPng, filename)),
        savingAttachments(id, saveFile, attachments),
      ]);
      return { action, filename };
    },
  };
}
