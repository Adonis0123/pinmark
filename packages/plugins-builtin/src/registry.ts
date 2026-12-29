import type { AnnotatorPlugin, HostKind } from '@ua/core';
import { aiClipboardSomMeta, createAiClipboardSom } from './ai-clipboard-som.js';
import { fetchImageWithCors } from './browser-io.js';
import type { PluginConfig } from './config-schema.js';
import { parseConfig } from './config-schema.js';
import { consoleErrorsMeta, createConsoleErrorsEnricher } from './console-errors.js';
import { createDomHybridEnricher, domHybridMeta } from './dom-hybrid-enricher.js';
import { createEnvContextEnricher, envContextMeta } from './env-context.js';
import { createFailedRequestsEnricher, failedRequestsMeta } from './failed-requests.js';
import { createImageEditPrompt, imageEditPromptMeta } from './image-edit-prompt.js';
import { createJsonExport, jsonExportMeta } from './json-export.js';
import { createMediaElementPlugin, mediaElementMeta } from './media-element.js';
import type { PluginMeta } from './meta.js';
import {
  createDisplayMediaCapture,
  pageScreenshotDisplayMediaMeta,
} from './page-screenshot-display-media.js';
import { createSnapdomCapture, pageScreenshotSnapdomMeta } from './page-screenshot-snapdom.js';
import { createPixelResolver } from './pixels.js';
import type { BuiltinPorts, PixelResolver } from './ports.js';
import { createScreenshotExport, screenshotExportMeta } from './screenshot-export.js';
import {
  createIndexedDbHistory,
  createMemoryStorage,
  indexedDbHistoryMeta,
  memoryOnlyMeta,
} from './storage.js';
import { createWebhookMultipart, webhookMultipartMeta } from './webhook-multipart.js';

type Context = {
  ports: BuiltinPorts;
  config: PluginConfig;
  pixels: PixelResolver;
  allowProdReact?: boolean;
};

export type CatalogEntry = PluginMeta & {
  /** Undefined when a required port is missing. */
  create(context: Context): AnnotatorPlugin | undefined;
};

const entry = <
  const M extends PluginMeta,
  P extends AnnotatorPlugin & { readonly id: M['id']; readonly kind: M['kind'] },
>(
  meta: M,
  create: (context: Context) => P | undefined,
): M & { readonly create: (context: Context) => P | undefined } => ({ ...meta, create });

/**
 * Registration order.
 * - Core uses the first storage plugin unless told otherwise, so `indexeddb-history` precedes
 *   `memory-only` to take effect when switched on.
 * - `page-screenshot-snapdom` precedes `page-screenshot-display-media`: since `snapdom` is opt-in,
 *   the default uses `display-media`; when `snapdom` is explicitly enabled, it takes precedence
 *   unless the target requests `engine: 'display-media'`.
 */
const CATALOG = [
  entry(mediaElementMeta, ({ ports, pixels }) => createMediaElementPlugin({ ...ports, pixels })),
  entry(domHybridMeta, ({ ports, config }) =>
    createDomHybridEnricher({ config, ...(ports.domHit && { domHit: ports.domHit }) }),
  ),
  entry(envContextMeta, ({ ports }) =>
    createEnvContextEnricher(ports.collectEnv ? { collect: ports.collectEnv } : {}),
  ),
  entry(indexedDbHistoryMeta, ({ ports }) =>
    ports.sessionStore && createIndexedDbHistory(ports.sessionStore),
  ),
  entry(memoryOnlyMeta, ({ ports }) => createMemoryStorage(ports)),
  entry(imageEditPromptMeta, ({ ports: { clipboard, saveFile }, pixels }) =>
    createImageEditPrompt({ clipboard, saveFile, pixels }),
  ),
  entry(aiClipboardSomMeta, ({ ports, config }) =>
    createAiClipboardSom({
      ...ports,
      config,
      chooseAction: () => ports.chooseAction?.(aiClipboardSomMeta.id),
    }),
  ),
  entry(screenshotExportMeta, ({ ports, config }) =>
    createScreenshotExport({
      ...ports,
      config,
      chooseAction: () => ports.chooseAction?.(screenshotExportMeta.id),
    }),
  ),
  entry(jsonExportMeta, ({ ports, config }) =>
    createJsonExport({
      ...ports,
      config,
      chooseAction: () => ports.chooseAction?.(jsonExportMeta.id),
    }),
  ),
  entry(webhookMultipartMeta, ({ ports, config, pixels }) =>
    createWebhookMultipart({ config, pixels, httpFetch: ports.httpFetch }),
  ),
  entry(consoleErrorsMeta, ({ ports, config }) =>
    createConsoleErrorsEnricher({
      config,
      ...(ports.consoleCollector && { collector: ports.consoleCollector }),
      ...(ports.now && { now: ports.now }),
    }),
  ),
  entry(failedRequestsMeta, ({ ports, config }) =>
    createFailedRequestsEnricher({
      config,
      ...(ports.requestCollector && { collector: ports.requestCollector }),
      ...(ports.now && { now: ports.now }),
    }),
  ),
  entry(pageScreenshotSnapdomMeta, ({ ports, allowProdReact }) =>
    ports.snapdom &&
    createSnapdomCapture({
      snapdom: ports.snapdom,
      ...(ports.hideOverlay && { hideOverlay: ports.hideOverlay }),
      ...(allowProdReact && { allowProdReact: true }),
    }),
  ),
  entry(pageScreenshotDisplayMediaMeta, ({ ports, allowProdReact }) =>
    createDisplayMediaCapture({
      ...(ports.hideOverlay && { hideOverlay: ports.hideOverlay }),
      ...(ports.getDisplayMedia && { getDisplayMedia: ports.getDisplayMedia }),
      ...(allowProdReact && { allowProdReact: true }),
    }),
  ),
] as const;

type AssertUniqueIds<
  T extends readonly { readonly id: string }[],
  Seen extends string = never,
> = T extends readonly [
  infer H extends { readonly id: string },
  ...infer R extends readonly { readonly id: string }[],
]
  ? H['id'] extends Seen
    ? never
    : AssertUniqueIds<R, Seen | H['id']>
  : true;

const _assertUniqueCatalogIds: AssertUniqueIds<typeof CATALOG> = true;
void _assertUniqueCatalogIds;

export const PLUGIN_CATALOG: readonly CatalogEntry[] = CATALOG;

type ConfigurableSdkIdOf<T extends readonly PluginMeta[]> = {
  [K in keyof T]: T[K] extends {
    readonly status: 'ready';
    readonly supports: readonly (infer S)[];
  }
    ? 'sdk' extends S
      ? T[K] extends { readonly required: true }
        ? never
        : T[K]['id']
      : never
    : never;
}[number];

/** Ready, non-required catalog plugin IDs that support the `sdk` host. */
export type ConfigurableSdkPluginId = ConfigurableSdkIdOf<typeof CATALOG>;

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
  const domSetting = Object.hasOwn(settings, domHybridMeta.id)
    ? settings[domHybridMeta.id]
    : undefined;
  const allowProdReact =
    parseConfig(domHybridMeta.configSchema, domSetting?.config).config.prodComponentHints === true;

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
    const plugin = entry.create({
      ports,
      config,
      pixels,
      ...(allowProdReact && { allowProdReact: true }),
    });
    if (plugin) plugins.push(plugin);
    else skipped.push({ id: entry.id, reason: 'missing-port' });
  }
  return { plugins, skipped };
}

/** The plugins that are on without any settings. */
export function defaultPlugins(host: HostKind, ports: BuiltinPorts = {}): AnnotatorPlugin[] {
  return createPlugins(host, ports).plugins;
}
