import type { OutputPlugin, Wordings } from '@ua/core';
import { createBrowserClipboard, saveWithAnchor } from './browser-io.js';
import type { PluginConfig } from './config-schema.js';
import { definePluginMeta, named, pluginBase } from './meta.js';
import { delivering, jsonFilename, outputFailure, saving } from './output-shared.js';
import type { ClipboardPort, SaveFile } from './ports.js';

export type JsonExportAction = 'copy-json' | 'download';

const ACTIONS = ['copy-json', 'download'] as const satisfies readonly [
  JsonExportAction,
  ...JsonExportAction[],
];

const JSON_NOT_COPIED: Wordings = {
  en: 'The JSON could not be copied',
  zh: 'JSON 没有写进剪贴板',
};

const JSON_NOT_SAVED: Wordings = {
  en: 'The JSON file could not be saved',
  zh: 'JSON 文件无法保存',
};

export const jsonExportMeta = definePluginMeta({
  id: 'json-export',
  kind: 'output',
  ...named(
    { en: 'Structured JSON', zh: '结构化 JSON' },
    {
      en: 'Copies or downloads redacted annotations, page data and environment as formatted JSON.',
      zh: '把脱敏后的标注、网页数据和环境信息复制或下载为格式化的 JSON。',
    },
  ),
  supports: ['sdk', 'extension'],
  capabilities: [],
  defaultEnabled: true,
  status: 'ready',
  configSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        title: '默认动作',
        description: '界面没有指定动作时用这一项。',
        default: 'copy-json',
        enum: ACTIONS,
        enumTitles: ['复制 JSON', '下载 JSON 文件'],
      },
    },
  },
});

export type JsonExportReceipt = { action: JsonExportAction; filename?: string };

export type JsonExportOptions = {
  clipboard?: ClipboardPort;
  saveFile?: SaveFile;
  chooseAction?: () => string | undefined;
  config?: PluginConfig;
  now?: () => number;
};

export function createJsonExport(
  options: JsonExportOptions = {},
): OutputPlugin<JsonExportReceipt> & { readonly id: 'json-export' } {
  const { id } = jsonExportMeta;
  const clipboard = options.clipboard ?? createBrowserClipboard();
  const saveFile = options.saveFile ?? saveWithAnchor;
  const now = options.now ?? Date.now;
  const nextAction = (): JsonExportAction =>
    (options.chooseAction?.() ?? options.config?.action) === 'download' ? 'download' : 'copy-json';

  return {
    ...pluginBase(jsonExportMeta),
    kind: 'output',
    label: jsonExportMeta.label,
    labels: jsonExportMeta.labels,
    async format(session, { itemIds }, { text }) {
      const data = text.formatSessionJson(session, { itemIds });
      return {
        kind: 'json',
        data,
        filename: jsonFilename(now()),
      };
    },
    delivery: () => (nextAction() === 'download' ? 'download' : 'clipboard'),
    async deliver(payload) {
      if (payload.kind !== 'json') throw outputFailure(id, 'Expected a JSON payload');
      const serialized = JSON.stringify(payload.data, null, 2);
      if (nextAction() === 'download') {
        const blob = new Blob([serialized], { type: 'application/json;charset=utf-8' });
        await saving(id, () => saveFile(blob, payload.filename), JSON_NOT_SAVED);
        return { action: 'download', filename: payload.filename };
      }
      await delivering(id, JSON_NOT_COPIED, clipboard.writeText(serialized));
      return { action: 'copy-json' };
    },
  };
}
