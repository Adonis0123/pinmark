import type { PluginSetting, PluginSettings } from '@ua/plugins-builtin';

const KEY = 'settings';

export type Settings = {
  plugins: PluginSettings;
  /** Output plugin preselected for sending. Missing until the user has chosen one. */
  sendTo?: string;
};

export type SettingsChange = (latest: Settings) => Settings;

export const HISTORY = 'indexeddb-history';

/**
 * Nothing shows the history yet, so the settings page has no switch for it, and what cannot be
 * switched off must not run. Only what applies changes: the stored choice stays for the day there
 * is something to show.
 */
export const withoutHistory = (settings: Settings): Settings => ({
  ...settings,
  plugins: { ...settings.plugins, [HISTORY]: { ...settings.plugins[HISTORY], enabled: false } },
});

export interface SettingsStore {
  load(): Promise<Settings>;
  /** Applies one change to what is stored by then, so that several open pages do not undo each other. */
  update(change: SettingsChange): Promise<Settings>;
  /** Also called for writes of this page. */
  onChange(listener: (settings: Settings) => void): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Drops whatever does not look like a setting; values are checked against the schema later. */
export function parseSettings(raw: unknown): Settings {
  const plugins = isRecord(raw) && isRecord(raw.plugins) ? raw.plugins : {};
  const entries = Object.entries(plugins).flatMap(([id, value]): Array<[string, PluginSetting]> => {
    if (!isRecord(value)) return [];
    const { enabled, config } = value;
    return [
      [
        id,
        { ...(typeof enabled === 'boolean' && { enabled }), ...(isRecord(config) && { config }) },
      ],
    ];
  });
  const sendTo = isRecord(raw) ? raw.sendTo : undefined;
  return { plugins: Object.fromEntries(entries), ...(typeof sendTo === 'string' && { sendTo }) };
}

/** Reading and writing are two steps, and another page of the extension may write in between. */
const exclusively = <T>(run: () => Promise<T>): Promise<T> =>
  globalThis.navigator?.locks ? navigator.locks.request('pinmark-settings', run) : run();

export function createSettingsStore(
  area: Pick<chrome.storage.StorageArea, 'get' | 'set' | 'onChanged'>,
): SettingsStore {
  const load = async () => parseSettings((await area.get(KEY))[KEY]);
  return {
    load,
    update: (change) =>
      exclusively(async () => {
        const next = change(await load());
        await area.set({ [KEY]: { version: 1, ...next } });
        return next;
      }),
    onChange: (listener) =>
      area.onChanged.addListener((changes) => {
        if (changes[KEY]) listener(parseSettings(changes[KEY].newValue));
      }),
  };
}

/** Numbered picture plus Markdown with page context: what an AI needs to act on a web page. */
const DEFAULT_OUTPUT = 'ai-clipboard-som';
/** Their payload always has text, whatever they do with it. */
const TEXT_OUTPUTS: readonly string[] = [DEFAULT_OUTPUT, 'image-edit-prompt'];
/** Leaves the annotations out, so it cannot be where they go by default. It stays in the export menu. */
const PLAIN_PICTURE = 'screenshot-export';

export const carriesAnnotations = (outputId: string): boolean => outputId !== PLAIN_PICTURE;

/** Which of the outputs that can run stands behind which button. */
export function outputRoles(
  available: readonly string[],
  sendTo: string | undefined,
): { send?: string; text?: string } {
  const able = available.filter(carriesAnnotations);
  const send = [sendTo, DEFAULT_OUTPUT].find((id) => id !== undefined && able.includes(id)) ?? able[0];
  const text = [send, ...TEXT_OUTPUTS].find(
    (id) => id !== undefined && TEXT_OUTPUTS.includes(id) && able.includes(id),
  );
  return { ...(send !== undefined && { send }), ...(text !== undefined && { text }) };
}
