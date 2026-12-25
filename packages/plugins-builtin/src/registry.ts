import type { AnnotatorPlugin, HostKind } from '@ua/core';
import { aiClipboardSomMeta, createAiClipboardSom } from './ai-clipboard-som.js';
import { fetchImageWithCors } from './browser-io.js';
import type { PluginConfig } from './config-schema.js';
import { parseConfig } from './config-schema.js';
import { createDomHybridEnricher, domHybridMeta } from './dom-hybrid-enricher.js';
import { createEnvContextEnricher, envContextMeta } from './env-context.js';
import { createImageEditPrompt, imageEditPromptMeta } from './image-edit-prompt.js';
import { createMediaElementPlugin, mediaElementMeta } from './media-element.js';
import type { PluginMeta } from './meta.js';
import { createPixelResolver } from './pixels.js';
import type { BuiltinPorts, PixelResolver } from './ports.js';
import {
  consoleErrorsMeta,
  createConsoleErrorsEnricher,
  createDisplayMediaCapture,
  createFailedRequestsEnricher,
  createSnapdomCapture,
  failedRequestsMeta,
  pageScreenshotDisplayMediaMeta,
  pageScreenshotSnapdomMeta,
} from './reserved.js';
import { createScreenshotExport, screenshotExportMeta } from './screenshot-export.js';
import {
  createIndexedDbHistory,
  createMemoryStorage,
  indexedDbHistoryMeta,
  memoryOnlyMeta,
} from './storage.js';
import { createWebhookMultipart, webhookMultipartMeta } from './webhook-multipart.js';

type Context = { ports: BuiltinPorts; config: PluginConfig; pixels: PixelResolver };

export type CatalogEntry = PluginMeta & {
  /** Undefined when a required port is missing. */
  create(context: Context): AnnotatorPlugin | undefined;
};

/**
 * Registration order. Core uses the first storage plugin unless told otherwise, so the history
 * store has to come before the memory one to take effect when it is switched on.
 */
export const PLUGIN_CATALOG: readonly CatalogEntry[] = [
  { ...mediaElementMeta, create: ({ ports, pixels }) => createMediaElementPlugin({ ...ports, pixels }) },
  {
    ...domHybridMeta,
    create: ({ ports, config }) =>
      createDomHybridEnricher({ config, ...(ports.domHit && { domHit: ports.domHit }) }),
  },
  {
    ...envContextMeta,
    create: ({ ports }) =>
      createEnvContextEnricher(ports.collectEnv ? { collect: ports.collectEnv } : {}),
  },
  {
    ...indexedDbHistoryMeta,
    create: ({ ports }) => ports.sessionStore && createIndexedDbHistory(ports.sessionStore),
  },
  { ...memoryOnlyMeta, create: ({ ports }) => createMemoryStorage(ports) },
  {
    ...imageEditPromptMeta,
    create: ({ ports: { clipboard, saveFile }, pixels }) =>
      createImageEditPrompt({ clipboard, saveFile, pixels }),
  },
  {
    ...aiClipboardSomMeta,
    create: ({ ports, config }) =>
      createAiClipboardSom({
        ...ports,
        config,
        chooseAction: () => ports.chooseAction?.(aiClipboardSomMeta.id),
      }),
  },
  {
    ...screenshotExportMeta,
    create: ({ ports, config }) =>
      createScreenshotExport({
        ...ports,
        config,
        chooseAction: () => ports.chooseAction?.(screenshotExportMeta.id),
      }),
  },
  {
    ...webhookMultipartMeta,
    create: ({ ports, config, pixels }) =>
      createWebhookMultipart({ config, pixels, httpFetch: ports.httpFetch }),
  },
  { ...consoleErrorsMeta, create: createConsoleErrorsEnricher },
  { ...failedRequestsMeta, create: createFailedRequestsEnricher },
  { ...pageScreenshotSnapdomMeta, create: createSnapdomCapture },
  { ...pageScreenshotDisplayMediaMeta, create: createDisplayMediaCapture },
];

export type PluginSetting = { enabled?: boolean; config?: Record<string, unknown> };
export type PluginSettings = Readonly<Record<string, PluginSetting>>;

export type SkippedPlugin = {
  id: string;
  reason: 'reserved' | 'missing-port' | 'invalid-config';
};

/** Whether a plugin runs under these settings. Reserved ones never do, required ones always. */
export function isPluginEnabled(meta: PluginMeta, setting: PluginSetting | undefined): boolean {
  if (meta.status === 'reserved') return false;
  return meta.required === true || (setting?.enabled ?? meta.defaultEnabled);
}

/** Builds the plugins switched on by `settings`; anything asked for but left out is reported. */
export function createPlugins(
  host: HostKind,
  ports: BuiltinPorts = {},
  settings: PluginSettings = {},
): { plugins: AnnotatorPlugin[]; skipped: SkippedPlugin[] } {
  const plugins: AnnotatorPlugin[] = [];
  const skipped: SkippedPlugin[] = [];
  const pixels =
    ports.pixels ?? createPixelResolver(ports.fetchImage ?? fetchImageWithCors, ports.now);
  for (const entry of PLUGIN_CATALOG) {
    if (!entry.supports.includes(host)) continue;
    const setting = Object.hasOwn(settings, entry.id) ? settings[entry.id] : undefined;
    if (!isPluginEnabled(entry, setting)) {
      const isAsked = entry.status === 'reserved' && setting?.enabled === true;
      if (isAsked) skipped.push({ id: entry.id, reason: 'reserved' });
      continue;
    }
    const { config, errors } = parseConfig(entry.configSchema, setting?.config, {
      enforceRequired: true,
    });
    if (Object.keys(errors).length > 0) {
      skipped.push({ id: entry.id, reason: 'invalid-config' });
      continue;
    }
    const plugin = entry.create({ ports, config, pixels });
    if (plugin) plugins.push(plugin);
    else skipped.push({ id: entry.id, reason: 'missing-port' });
  }
  return { plugins, skipped };
}

/** The plugins that are on without any settings. */
export function defaultPlugins(host: HostKind, ports: BuiltinPorts = {}): AnnotatorPlugin[] {
  return createPlugins(host, ports).plugins;
}
