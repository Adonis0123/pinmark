import type { DiagnosticCollector } from '@ua/browser';
import { createFailedRequestCollector } from '@ua/browser';
import type { EnricherPlugin } from '@ua/core';
import type { PluginConfig } from './config-schema.js';
import { parseConfig } from './config-schema.js';
import { definePluginMeta, named, pluginBase } from './meta.js';
import type { FailedRequestEntry } from './ports.js';

export type { FailedRequestEntry } from './ports.js';

export const failedRequestsMeta = definePluginMeta({
  id: 'failed-requests',
  kind: 'enricher',
  ...named(
    { en: 'Failed network requests', zh: '失败的网络请求' },
    {
      en: 'Attaches recent failed fetch and XHR requests observed before each annotation.',
      zh: '附上标注前最近失败的 fetch 和 XHR 网络请求摘要。',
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
        description: '关联标注创建时间前这一时间段内失败的网络请求。',
        default: 30_000,
        minimum: 1_000,
        maximum: 120_000,
      },
      maxEntries: {
        type: 'integer',
        title: '最多条数',
        description: '每条标注最多附带的失败请求条数。',
        default: 10,
        minimum: 1,
        maximum: 50,
      },
    },
  },
});

export type FailedRequestsOptions = {
  collector?: DiagnosticCollector<FailedRequestEntry>;
  config?: PluginConfig;
  target?: Window;
  now?: () => number;
};

export function createFailedRequestsEnricher(
  options: FailedRequestsOptions = {},
): EnricherPlugin & { readonly id: 'failed-requests' } {
  const { config } = parseConfig(failedRequestsMeta.configSchema, options.config);
  const windowMs = Number(config.windowMs);
  const maxEntries = Number(config.maxEntries);
  const collector =
    options.collector ??
    createFailedRequestCollector({
      maxEntries: Math.max(maxEntries * 4, 100),
      windowMs: Math.max(windowMs * 2, 120_000),
      ...(options.target && { target: options.target }),
      ...(options.now && { now: options.now }),
    });

  return {
    ...pluginBase(failedRequestsMeta),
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
      return entries.length > 0 ? { extras: { [failedRequestsMeta.id]: { entries } } } : {};
    },
  };
}
