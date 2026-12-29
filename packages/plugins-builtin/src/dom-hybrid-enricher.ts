import type { DomEnrichment, EnricherPlugin } from '@ua/core';
import type { PluginConfig } from './config-schema.js';
import { definePluginMeta, pluginBase } from './meta.js';
import type { DomHitPort } from './ports.js';

export const domHybridMeta = definePluginMeta({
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
      prodComponentHints: {
        type: 'boolean',
        title: '生产态组件提示',
        description: '网页是生产版本时，尽量附上可读的 React 组件名与安全属性白名单。',
        default: false,
      },
    },
  },
});

function withoutSource(dom: DomEnrichment): DomEnrichment {
  if (dom.status !== 'matched') return dom;
  return { ...dom, matches: dom.matches.map(({ source: _source, ...match }) => match) };
}

function withoutProdProps(dom: DomEnrichment): DomEnrichment {
  if (dom.status !== 'matched') return dom;
  return {
    ...dom,
    matches: dom.matches.map((match) => {
      if (!match.source) return match;
      const { propKeys: _pk, safeProps: _sp, ...source } = match.source;
      return { ...match, source };
    }),
  };
}

export function createDomHybridEnricher(
  options: { domHit?: DomHitPort; config?: PluginConfig } = {},
): EnricherPlugin & { readonly id: 'dom-hybrid-enricher' } {
  const { domHit } = options;
  const includeSource = options.config?.sourceLocation === true;
  const allowProdReact = options.config?.prodComponentHints === true;
  const wantSource = includeSource || allowProdReact;
  const filterSource = (dom: DomEnrichment): DomEnrichment => {
    if (!wantSource) return withoutSource(dom);
    return allowProdReact ? dom : withoutProdProps(dom);
  };

  return {
    ...pluginBase(domHybridMeta),
    kind: 'enricher',
    prepare: ({ target }) => domHit?.prepare(target),
    async enrichItem(item, { prepared, runtimeCapabilities, signal }) {
      const remote = runtimeCapabilities?.resolveDomAt;
      const resolveOptions = {
        snapshot: prepared,
        includeSource: wantSource,
        ...(allowProdReact && { allowProdReact: true }),
        signal,
      };

      if (item.shape.kind === 'arrow') {
        const fromPin = { kind: 'pin' as const, pointPct: item.shape.fromPct };
        const toPin = { kind: 'pin' as const, pointPct: item.shape.toPct };
        let dom: DomEnrichment;
        let toDom: DomEnrichment;
        if (remote) {
          [dom, toDom] = await Promise.all([remote(fromPin, signal), remote(toPin, signal)]);
        } else if (domHit?.resolveArrowEnds) {
          ({ dom, toDom } = await domHit.resolveArrowEnds(item.shape, resolveOptions));
        } else if (domHit) {
          [dom, toDom] = await Promise.all([
            domHit.resolveAt(fromPin, resolveOptions),
            domHit.resolveAt(toPin, resolveOptions),
          ]);
        } else {
          const unavailable: DomEnrichment = {
            status: 'unavailable',
            reason: 'No DOM access in this host',
          };
          dom = unavailable;
          toDom = unavailable;
        }
        return { dom: filterSource(dom), toDom: filterSource(toDom) };
      }

      let dom: DomEnrichment;
      // In the extension the page DOM lives in another context, so its resolver goes first.
      if (remote) dom = await remote(item.shape, signal);
      else if (domHit) dom = await domHit.resolveAt(item.shape, resolveOptions);
      else dom = { status: 'unavailable', reason: 'No DOM access in this host' };
      return { dom: filterSource(dom) };
    },
  };
}
