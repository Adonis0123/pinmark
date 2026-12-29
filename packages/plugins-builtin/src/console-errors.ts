import type { DiagnosticCollector } from '@ua/browser';
import { createConsoleErrorCollector } from '@ua/browser';
import type { EnricherPlugin } from '@ua/core';
import type { PluginConfig } from './config-schema.js';
import { parseConfig } from './config-schema.js';
import { definePluginMeta, named, pluginBase } from './meta.js';
import type { ConsoleErrorEntry } from './ports.js';

export type { ConsoleErrorEntry } from './ports.js';

export const consoleErrorsMeta = definePluginMeta({
  id: 'console-errors',
  kind: 'enricher',
  ...named(
    { en: 'Console errors', zh: '控制台报错' },
    {
      en: 'Attaches recent console errors and warnings observed before each annotation.',
      zh: '附上标注前最近记录到的控制台报错和警告。',
    },
  ),
  supports: ['sdk', 'extension'],
  capabilities: ['read:dom'],
  defaultEnabled: false,
  status: 'ready',
  configSchema: {
    type: 'object',
    properties: {
      windowMs: {
        type: 'integer',
        title: '回溯时间窗（毫秒）',
        description: '关联标注创建时间前这一时间段内的控制台报错。',
        default: 30_000,
        minimum: 1_000,
        maximum: 120_000,
      },
      maxEntries: {
        type: 'integer',
        title: '最多条数',
        description: '每条标注最多附带的控制台报错条数。',
        default: 10,
        minimum: 1,
        maximum: 50,
      },
    },
  },
});

export type ConsoleErrorsOptions = {
  collector?: DiagnosticCollector<ConsoleErrorEntry>;
  config?: PluginConfig;
  target?: Window;
  now?: () => number;
};

export function createConsoleErrorsEnricher(
  options: ConsoleErrorsOptions = {},
): EnricherPlugin & { readonly id: 'console-errors' } {
  const { config } = parseConfig(consoleErrorsMeta.configSchema, options.config);
  const windowMs = Number(config.windowMs);
  const maxEntries = Number(config.maxEntries);
  const collector =
    options.collector ??
    createConsoleErrorCollector({
      maxEntries: Math.max(maxEntries * 4, 100),
      windowMs: Math.max(windowMs * 2, 120_000),
      ...(options.target && { target: options.target }),
      ...(options.now && { now: options.now }),
    });

  return {
    ...pluginBase(consoleErrorsMeta),
    kind: 'enricher',
    setup() {
      collector.start();
    },
    dispose() {
      collector.stop();
    },
    async enrichItem(item, { signal }) {
      signal.throwIfAborted();
      const entries = collector.query({
        since: item.createdAt - windowMs,
        until: item.createdAt,
        limit: maxEntries,
      });
      return entries.length > 0 ? { extras: { [consoleErrorsMeta.id]: { entries } } } : {};
    },
  };
}
