import type { DomEnrichment, EnricherPlugin } from '@ua/core';
import type { PluginConfig } from './config-schema.js';
import type { PluginMeta } from './meta.js';
import { pluginBase } from './meta.js';
import type { DomHitPort } from './ports.js';

export const domHybridMeta: PluginMeta = {
  id: 'dom-hybrid-enricher',
  kind: 'enricher',
  label: '网页元素信息',
  description: '记录落点对应的网页元素（选择器、可见文字、样式），帮 AI 找到位置。',
  supports: ['sdk', 'extension'],
  capabilities: ['read:dom'],
  defaultEnabled: true,
  status: 'ready',
  configSchema: {
    type: 'object',
    properties: {
      sourceLocation: {
        type: 'boolean',
        title: '开发态源码定位',
        description: '网页是开发版本时，附上组件名和源码文件的相对路径。',
        default: false,
      },
    },
  },
};

function withoutSource(dom: DomEnrichment): DomEnrichment {
  if (dom.status !== 'matched') return dom;
  return { ...dom, matches: dom.matches.map(({ source: _source, ...match }) => match) };
}

export function createDomHybridEnricher(
  options: { domHit?: DomHitPort; config?: PluginConfig } = {},
): EnricherPlugin {
  const { domHit } = options;
  const includeSource = options.config?.sourceLocation === true;
  return {
    ...pluginBase(domHybridMeta),
    kind: 'enricher',
    prepare: ({ target }) => domHit?.prepare(target),
    async enrichItem(item, { prepared, runtimeCapabilities, signal }) {
      const remote = runtimeCapabilities?.resolveDomAt;
      let dom: DomEnrichment;
      // In the extension the page DOM lives in another context, so its resolver goes first.
      if (remote) dom = await remote(item.shape, signal);
      else if (domHit) {
        dom = await domHit.resolveAt(item.shape, { snapshot: prepared, includeSource, signal });
      } else dom = { status: 'unavailable', reason: 'No DOM access in this host' };
      return { dom: includeSource ? dom : withoutSource(dom) };
    },
  };
}
