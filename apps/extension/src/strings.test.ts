// @vitest-environment happy-dom
import type { ConfigField } from '@ua/plugins-builtin';
import { isChoice, PLUGIN_CATALOG } from '@ua/plugins-builtin';
import type { Strings as LayerStrings } from '@ua/ui';
import { stringsFor as layerStringsFor } from '@ua/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Strings } from './strings.js';
import { EN, stringsFor, ZH } from './strings.js';

const HAN = /[\u4e00-\u9fff]/;
/** Says the same in both languages. */
const NEUTRAL = ['language', 'locale'];

type Leaf = { path: string; value: unknown };

function leaves(value: unknown, path = ''): Leaf[] {
  if (typeof value !== 'object' || value === null) return [{ path, value }];
  return Object.entries(value).flatMap(([key, inner]) =>
    leaves(inner, path === '' ? key : `${path}.${key}`),
  );
}

/** Every string in whatever a function of the table gives back. */
const strings = (value: unknown): string[] =>
  leaves(value).flatMap(({ value: leaf }) => (typeof leaf === 'string' ? [leaf] : []));

const webhook = PLUGIN_CATALOG.find(({ id }) => id === 'webhook-multipart')!;
const timeout = webhook.configSchema.properties.timeoutSeconds!;
const history = PLUGIN_CATALOG.find(({ id }) => id === 'indexeddb-history')!;

/**
 * What each function of the table is called with here. One without an entry fails the test.
 * `word`: something a caller would put in, in the language of the table.
 */
const calls = (layer: LayerStrings, word: string): Record<string, unknown[]> => ({
  'canvas.problem': ['webhook-multipart', word],
  'canvas.startFailed': [undefined],
  'blocked.files': [word],
  'welcome.practice.marked': [layer],
  'welcome.steps.menu': [word],
  'options.intro.how': [word],
  'options.send.unavailable': [word, word],
  'options.send.changed': [word],
  'options.send.refused': [word],
  'options.send.toWebhook': [layer],
  'options.send.hint': [word, word],
  'options.webhook.hint': [''],
  'options.webhook.refused': [word],
  'options.notSaved': [word],
  'catalog.plugin': [history],
  'catalog.field': ['webhook-multipart', 'timeoutSeconds'],
  'catalog.problem': [timeout, 0, '请填 1 到 300 之间的整数'],
});

/** All that a table can say, with every function called once. */
function said(table: Strings, layer = layerStringsFor(table.language)): Leaf[] {
  const samples = calls(layer, table.language === 'zh' ? '字' : 'x');
  return leaves(table).flatMap(({ path, value }) => {
    if (NEUTRAL.includes(path)) return [];
    if (typeof value !== 'function') return [{ path, value }];
    expect(samples, `a call for ${path}`).toHaveProperty([path]);
    return strings(value(...samples[path]!)).map((text) => ({ path, value: text }));
  });
}

const at = (table: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((inner, key) => (inner as Record<string, unknown>)[key], table);

afterEach(() => vi.unstubAllGlobals());

describe('the two tables', () => {
  it('have the same keys, with the same kind of value under each', () => {
    const shape = (table: Strings) =>
      leaves(table).map(({ path, value }) => `${path}: ${typeof value}`);
    expect(shape(ZH)).toEqual(shape(EN));
    expect(shape(EN).length).toBeGreaterThan(80);
  });

  it('say everything in their own language', () => {
    for (const { path, value } of said(EN)) expect(value, path).not.toMatch(HAN);
    for (const { path, value } of said(ZH)) {
      // Not what only joins words, or the empty half of a sentence that has its words on one side.
      if (/\p{L}/u.test(String(value))) expect(value, path).toMatch(HAN);
    }
  });

  it.each([
    ['zh-CN', 'zh'],
    ['zh-TW', 'zh'],
    ['zh', 'zh'],
    ['en-US', 'en'],
    ['ja', 'en'],
    ['zhx', 'en'],
  ])('go by the browser, like the layer: %s', (browser, language) => {
    vi.stubGlobal('navigator', { language: browser });
    expect(stringsFor().language).toBe(language);
    expect(stringsFor('auto').language).toBe(layerStringsFor('auto').language);
    expect(stringsFor('zh')).toBe(ZH);
    expect(stringsFor('en')).toBe(EN);
  });
});

describe('names of layer buttons', () => {
  /** A table in which every string is its own path, so that the origin of a word can be told. */
  const marked = (value: unknown, path = ''): unknown => {
    if (typeof value === 'string') return `<${path}>`;
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, marked(inner, path === '' ? key : `${path}.${key}`)]),
    );
  };
  const plain = (text: unknown) => String(text).replace(/\u00a0/g, ' ');

  it.each([EN, ZH])('come from the table of the layer ($language)', (table) => {
    const layer = layerStringsFor(table.language);
    const takers = Object.entries(calls(layer, '')).flatMap(([path, args]) =>
      args.includes(layer) ? [path] : [],
    );
    const quoted = takers.map((path) => {
      const quote = at(table, path) as (layer: LayerStrings) => string;
      const [, from = ''] = /<([^>]+)>/.exec(quote(marked(layer) as LayerStrings)) ?? [];
      // What the user reads is what the layer shows under that key, in this language.
      expect(plain(quote(layer)), path).toContain(at(layer, from));
      return [path, from];
    });
    expect(quoted).toEqual([
      ['welcome.practice.marked', 'delivery.clipboard.action'],
      ['options.send.toWebhook', 'delivery.send.action'],
    ]);
  });

  it.each([EN, ZH])('are not written down a second time ($language)', (table) => {
    const layer = layerStringsFor(table.language);
    const buttons = Object.values(layer.delivery).map(({ action }) => action);
    for (const { path, value } of said(table, marked(layer) as LayerStrings)) {
      for (const button of buttons) {
        expect(plain(value), path).not.toContain(`“${button}”`);
        expect(plain(value), path).not.toContain(`「${button}」`);
      }
    }
  });
});

describe('names that the browser shows in the language of its interface', () => {
  it.each([
    [EN, ZH],
    [ZH, EN],
  ])('come from the caller, who knows that language ($language)', (table, other) => {
    const quotes: Array<[(name: string) => string, string]> = [
      [table.welcome.steps.menu, other.action.menu],
      [table.options.intro.how, other.action.menu],
      [table.blocked.files, other.browser.fileAccess],
    ];
    for (const [quote, name] of quotes) {
      const text = quote(name);
      expect(text).toContain(table.language === 'en' ? `“${name}”` : `「${name}」`);
      // The sentence around the name stays in the language of the page.
      expect(HAN.test(text.replace(name, ''))).toBe(table.language === 'zh');
    }
  });

  it.each([EN, ZH])('are not written down a second time ($language)', (table) => {
    const names = [table.action.menu, table.action.title, table.manifest.command, table.browser.fileAccess];
    const own = ['action.menu', 'action.title', 'manifest.command', 'browser.fileAccess'];
    for (const { path, value } of said(table)) {
      if (own.includes(path)) continue;
      for (const name of names) expect(value, path).not.toContain(name);
    }
  });
});

describe('the plugin catalog in English', () => {
  // As on the settings page: what the extension can run and the user can set.
  const shown = PLUGIN_CATALOG.filter(
    ({ supports, status, required, kind }) =>
      supports.includes('extension') && status === 'ready' && !required && kind !== 'capture',
  );
  const fields = shown.flatMap((plugin) =>
    Object.entries(plugin.configSchema.properties).map(([name, field]) => ({ plugin, name, field })),
  );

  it('names every plugin and every field', () => {
    expect(shown.length).toBeGreaterThan(5);
    for (const plugin of shown) {
      const { label, description } = EN.catalog.plugin(plugin);
      expect([label, description].join(), plugin.id).not.toMatch(HAN);
      expect(ZH.catalog.plugin(plugin)).toEqual({
        label: plugin.label,
        description: plugin.description,
      });
    }
    expect(fields.length).toBeGreaterThan(5);
    for (const { plugin, name, field } of fields) {
      const words = { ...field, ...EN.catalog.field(plugin.id, name) };
      const all = [words.title, words.description ?? '', ...(isChoice(words) ? words.enumTitles : [])];
      expect(all.join(), `${plugin.id}.${name}`).not.toMatch(HAN);
      if (isChoice(words)) expect(words.enumTitles).toHaveLength(words.enum.length);
      expect({ ...field, ...ZH.catalog.field(plugin.id, name) }).toEqual(field);
    }
  });

  it.each<[string, ConfigField, unknown, RegExp]>([
    ['a number out of range', timeout, 0, /from 1 to 300/],
    ['words for a number', timeout, 'soon', /from 1 to 300/],
    ['no address', webhook.configSchema.properties.url!, 'hooks.example', /http:\/\/ or https:\/\//],
    ['a long address', webhook.configSchema.properties.url!, `https://a.example/${'x'.repeat(2048)}`, /2048 characters/],
    ['no text', webhook.configSchema.properties.url!, 5, /text/],
    ['no switch', webhook.configSchema.properties.includeCrops!, 'yes', /on or off/],
    [
      'no choice',
      PLUGIN_CATALOG.find(({ id }) => id === 'ai-clipboard-som')!.configSchema.properties.action!,
      'fax',
      /from the list/,
    ],
  ])('says why it refuses %s', (_name, field, value, reason) => {
    const problem = EN.catalog.problem(field, value, '中文');
    expect(problem).toMatch(reason);
    expect(problem).not.toMatch(HAN);
    expect(ZH.catalog.problem(field, value, '中文')).toBe('中文');
  });
});
