import type { AnnotatorPlugin, HostKind, PluginBase, PluginCapability, Wordings } from '@ua/core';
import type { ConfigSchema } from './config-schema.js';

/** Static description, readable without creating the plugin. */
export type PluginMeta = {
  id: string;
  kind: AnnotatorPlugin['kind'];
  label: string;
  description: string;
  /** Both in the languages of the annotation layer. `label` and `description` are the Chinese ones. */
  labels?: Wordings;
  descriptions?: Wordings;
  supports: readonly HostKind[];
  capabilities: readonly PluginCapability[];
  defaultEnabled: boolean;
  /** `reserved`: only the slot exists, it cannot be switched on. */
  status: 'ready' | 'reserved';
  /** The host cannot work without it, so settings pages must not offer to switch it off. */
  required?: boolean;
  configSchema: ConfigSchema;
};

/** The four fields of a meta that name an output. */
export const named = (labels: Wordings, descriptions: Wordings) => ({
  label: labels.zh,
  description: descriptions.zh,
  labels,
  descriptions,
});

export function pluginBase(meta: PluginMeta): PluginBase {
  return {
    id: meta.id,
    supports: [...meta.supports],
    capabilities: [...meta.capabilities],
    configSchema: meta.configSchema,
  };
}
