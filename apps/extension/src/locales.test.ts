import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import config from '../wxt.config.js';
import type { Strings } from './strings.js';
import { EN, ZH } from './strings.js';

const LOCALES = fileURLToPath(new URL('../public/_locales', import.meta.url));
/**
 * No folder for Traditional Chinese: neither the pages nor the layer have that table, and the
 * browser must not show one script where the extension writes the other. It gets English there.
 */
const TABLES: Record<string, Strings> = { en: EN, zh_CN: ZH };
const { manifest } = config as { manifest: { default_locale: string } };

/** What a folder has to say, word for word. */
const said = ({ language, manifest: { description, command }, action }: Strings) => ({
  language,
  description,
  actionTitle: action.title,
  command,
});

function messages(folder: string): Record<string, string> {
  const file: Record<string, { message: string }> = JSON.parse(
    readFileSync(`${LOCALES}/${folder}/messages.json`, 'utf8'),
  );
  return Object.fromEntries(Object.entries(file).map(([key, { message }]) => [key, message]));
}

describe('what the browser reads from _locales', () => {
  it('says the same as the table of that language', () => {
    expect(readdirSync(LOCALES).sort()).toEqual(Object.keys(TABLES).sort());
    for (const [folder, table] of Object.entries(TABLES)) {
      expect(messages(folder), folder).toEqual(said(table));
    }
  });

  it('has every message that the manifest asks for, also in the default language', () => {
    // Without the folder of the default language Chrome does not load the extension at all.
    expect(Object.keys(TABLES)).toContain(manifest.default_locale);
    const asked = [...JSON.stringify(manifest).matchAll(/__MSG_(\w+)__/g)].map(([, key]) => key);
    expect(asked.sort()).toEqual(['actionTitle', 'command', 'description']);
    for (const folder of Object.keys(TABLES)) {
      expect(Object.keys(messages(folder)), folder).toEqual(expect.arrayContaining(asked));
    }
  });

  it('keeps the description as short as Chrome wants it', () => {
    for (const { manifest: words } of [EN, ZH]) expect(words.description.length).toBeLessThanOrEqual(132);
  });
});
