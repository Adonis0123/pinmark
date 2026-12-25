import type { PluginMeta } from '@ua/plugins-builtin';
import { parseConfig, PLUGIN_CATALOG } from '@ua/plugins-builtin';
import type { Settings } from './settings.js';

/**
 * Drops stored values that are not valid (any more), so that their defaults apply. One of them would
 * otherwise keep the whole plugin from running. Not part of the store: the service worker reads the
 * store as well and does without the catalog.
 */
export function repairSettings(
  settings: Settings,
  catalog: readonly PluginMeta[] = PLUGIN_CATALOG,
): Settings {
  const plugins = Object.entries(settings.plugins).map(([id, setting]) => {
    const schema = catalog.find((plugin) => plugin.id === id)?.configSchema;
    if (!schema || !setting.config) return [id, setting] as const;
    const { errors } = parseConfig(schema, setting.config);
    const valid = Object.entries(setting.config).filter(([name]) => !Object.hasOwn(errors, name));
    return [id, { ...setting, config: Object.fromEntries(valid) }] as const;
  });
  return { ...settings, plugins: Object.fromEntries(plugins) };
}
