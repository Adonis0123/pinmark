import type { AnnotatorPlugin, HostKind, PluginBase, PluginCapability, Wordings } from '@ua/core';
import type { ConfigSchema } from './config-schema.js';

type PluginMetaBase = {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly supports: readonly HostKind[];
  readonly capabilities: readonly PluginCapability[];
  readonly defaultEnabled: boolean;
  /** `reserved`: only the slot exists, it cannot be switched on. */
  readonly status: 'ready' | 'reserved';
  /** The host cannot work without it, so settings pages must not offer to switch it off. */
  readonly required?: boolean;
  readonly configSchema: ConfigSchema;
};

/** Output plugins must declare bilingual labels and descriptions. */
export type OutputPluginMeta = PluginMetaBase & {
  readonly kind: 'output';
  /** Both in the languages of the annotation layer. `label` and `description` are the Chinese ones. */
  readonly labels: Wordings;
  readonly descriptions: Wordings;
};

export type OtherPluginMeta = PluginMetaBase & {
  readonly kind: Exclude<AnnotatorPlugin['kind'], 'output'>;
  /** Both in the languages of the annotation layer. `label` and `description` are the Chinese ones. */
  readonly labels?: Wordings;
  readonly descriptions?: Wordings;
};

/** Static description, readable without creating the plugin. */
export type PluginMeta = OutputPluginMeta | OtherPluginMeta;

/** Preserves literal metadata fields (`id`, `kind`, `supports`, `status`, `required`). */
export const definePluginMeta = <const M extends PluginMeta>(meta: M): M => meta;

/** The four fields of a meta that name a plugin in both languages. */
export const named = (labels: Wordings, descriptions: Wordings) => ({
  label: labels.zh,
  description: descriptions.zh,
  labels,
  descriptions,
});

export function pluginBase<const M extends PluginMeta>(
  meta: M,
): PluginBase & { readonly id: M['id'] } {
  return {
    id: meta.id,
    supports: [...meta.supports],
    capabilities: [...meta.capabilities],
    configSchema: meta.configSchema,
  };
}
