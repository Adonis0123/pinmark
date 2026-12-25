// @vitest-environment happy-dom
import type { PluginMeta } from '@ua/plugins-builtin';
import { PLUGIN_CATALOG } from '@ua/plugins-builtin';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeChrome } from '../../test/fake-chrome.js';
import { registeredMenu } from '../../test/worker-menu.js';
import type { Settings, SettingsStore } from '../settings.js';
import { createSettingsStore, outputRoles, parseSettings } from '../settings.js';
import { repairSettings } from '../repair-settings.js';
import { manifestLanguage } from '../strings.js';
import type { LanguageOption } from '@ua/ui';
import { stringsFor as layerStringsFor } from '@ua/ui';
import type { OptionsDeps } from './app.js';
import { renderOptions } from './app.js';

let root: HTMLElement;
/** What the page speaks. Chinese unless a test says otherwise: most of them read its sentences. */
let language: LanguageOption;
beforeEach(() => {
  root = document.createElement('main');
  document.body.replaceChildren(root);
  language = 'zh';
});
afterEach(() => vi.unstubAllGlobals());

const render = (deps: Omit<OptionsDeps, 'language' | 'menuLanguage'>) =>
  renderOptions({ ...deps, language, menuLanguage: language });

const byId = <T extends HTMLElement = HTMLInputElement>(id: string) =>
  document.getElementById(id) as T;
const status = () => root.querySelector('.status')?.textContent;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** `save` sees every write, with everything that is stored afterwards. */
async function open(
  saved: Partial<Settings> = {},
  catalog: readonly PluginMeta[] = PLUGIN_CATALOG,
  write: (settings: Settings) => Promise<void> = async () => undefined,
) {
  let latest: Settings = { plugins: {}, ...saved };
  const save = vi.fn(write);
  const settings: SettingsStore = {
    load: async () => latest,
    update: async (change) => {
      const next = change(latest);
      await save(next);
      return (latest = next);
    },
    onChange: () => undefined,
  };
  await render({ root, catalog, settings });
  return { save };
}

/** What the user does: change one control. The page has no button to press afterwards. */
async function set(id: string, value: string | boolean) {
  const control = byId(id);
  if (typeof value === 'boolean') control.checked = value;
  else control.value = value;
  control.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}

const URL_FIELD = 'webhook-multipart-url';
const SOURCE = 'dom-hybrid-enricher-sourceLocation';
const HOOK = 'https://hooks.example/x';
const HOOKED = { 'webhook-multipart': { enabled: true, config: { url: HOOK } } };

describe('what is shown', () => {
  it('starts with three choices and keeps the rest closed', async () => {
    await open();
    expect(root.textContent).toContain('仅当前屏');
    const details = root.querySelector('details')!;
    const upFront = [...root.querySelectorAll('input, select')].filter((el) => !details.contains(el));
    expect(upFront.map(({ id }) => id)).toEqual(['send-to', URL_FIELD, SOURCE]);
    expect(details.open).toBe(false);
    expect(details.contains(byId('plugin-env-context'))).toBe(true);
  });

  it('has no switch for the history, which nothing shows yet, and keeps what is stored about it', async () => {
    const plugins = { 'indexeddb-history': { enabled: true } };
    const store = await open({ plugins });
    expect(byId('plugin-indexeddb-history')).toBeNull();
    expect(root.textContent).not.toContain('历史');
    await set('plugin-env-context', false);
    expect(store.save).toHaveBeenLastCalledWith({
      plugins: { ...plugins, 'env-context': { enabled: false } },
    });
  });

  it('leaves out what nobody can act on', async () => {
    await open({ plugins: { 'console-errors': { enabled: true } } });
    expect(root.textContent).not.toContain('未实现');
    for (const id of ['console-errors', 'page-screenshot-snapdom', 'memory-only', 'media-element']) {
      expect(byId(`plugin-${id}`)).toBeNull();
    }
  });

  it('says so when there is nothing to configure', async () => {
    await open({}, []);
    expect(root.textContent).toContain('没有可以设置的内容');
    expect(root.querySelector('details')).toBeNull();
  });

  it('falls back to defaults for broken stored values', async () => {
    await open({
      sendTo: 'gone',
      plugins: { 'webhook-multipart': { enabled: true, config: { url: 5, timeoutSeconds: 0 } } },
    });
    expect(byId('send-to').value).toBe('ai-clipboard-som');
    expect(byId(URL_FIELD).value).toBe('');
    expect(byId('webhook-multipart-timeoutSeconds').value).toBe('30');
  });
});

describe('the default destination', () => {
  it('stores the choice and nothing else', async () => {
    const store = await open();
    await set('send-to', 'image-edit-prompt');
    expect(store.save.mock.calls).toEqual([[{ sendTo: 'image-edit-prompt', plugins: {} }]]);
  });

  it('offers the webhook once it has an address, and falls back when that is gone', async () => {
    const store = await open();
    const webhook = () =>
      [...byId<HTMLSelectElement>('send-to').options].find((o) => o.value === 'webhook-multipart')!;
    expect(webhook().disabled).toBe(true);
    await set(URL_FIELD, ` ${HOOK} `);
    expect(webhook().disabled).toBe(false);
    await set('send-to', 'webhook-multipart');
    expect(store.save).toHaveBeenLastCalledWith({ sendTo: 'webhook-multipart', plugins: HOOKED });
    await set(URL_FIELD, '');
    expect(byId('send-to').value).toBe('ai-clipboard-som');
    // The next address must not become the destination by itself.
    expect(store.save).toHaveBeenLastCalledWith({
      plugins: { 'webhook-multipart': { enabled: false, config: { url: '' } } },
    });
  });

  it('does not offer the plain screenshot, which would leave the annotations out', async () => {
    await open({ sendTo: 'screenshot-export' });
    const select = byId<HTMLSelectElement>('send-to');
    expect([...select.options].map(({ value }) => value)).not.toContain('screenshot-export');
    expect(select.value).toBe('ai-clipboard-som');
  });

  it('switches an output on that had been switched off', async () => {
    const store = await open({ plugins: { 'image-edit-prompt': { enabled: false } } });
    await set('send-to', 'image-edit-prompt');
    expect(store.save).toHaveBeenCalledWith({
      sendTo: 'image-edit-prompt',
      plugins: { 'image-edit-prompt': { enabled: true } },
    });
  });
});

describe('saving', () => {
  it('writes the changed value and keeps the ones without a control', async () => {
    const plugins = { unknown: { enabled: true }, 'env-context': { enabled: false }, ...HOOKED };
    const store = await open({ plugins });
    await set(SOURCE, true);
    expect(store.save).toHaveBeenCalledWith({
      plugins: {
        ...plugins,
        'dom-hybrid-enricher': { enabled: true, config: { sourceLocation: true } },
      },
    });
    expect(status()).toContain('已保存');
  });

  const TIMEOUT = 'webhook-multipart-timeoutSeconds';
  it.each(['0', '', '1.5', 'abc'])('refuses a timeout of "%s" next to the field', async (value) => {
    const store = await open({ plugins: HOOKED });
    await set(TIMEOUT, value);
    expect(store.save).not.toHaveBeenCalled();
    expect(byId(TIMEOUT).getAttribute('aria-invalid')).toBe('true');
    expect(byId(`${TIMEOUT}-error`).textContent).toMatch(/1 到 300.*还没有保存/);

    // Another change is saved without it, and what was typed stays.
    await set(SOURCE, true);
    expect(store.save.mock.lastCall?.[0].plugins).toMatchObject(HOOKED);
    expect(byId(TIMEOUT).value).toBe(value);
    expect(status()).toBe('没有全部保存，请看标红的那一项。');

    await set(TIMEOUT, '10');
    expect(byId(TIMEOUT).hasAttribute('aria-invalid')).toBe(false);
    expect(store.save.mock.lastCall?.[0].plugins['webhook-multipart']).toEqual({
      enabled: true,
      config: { url: HOOK, timeoutSeconds: 10 },
    });
  });

  it('forgets what cannot be corrected once its plugin is switched off', async () => {
    const [enricher] = PLUGIN_CATALOG.filter(({ id }) => id === 'env-context');
    const limit = { type: 'integer', title: 'Limit', default: 5, minimum: 1 } as const;
    const plugin = { ...enricher!, configSchema: { type: 'object', properties: { limit } } } as const;
    await open({}, [plugin]);
    await set('env-context-limit', '0');
    await set('plugin-env-context', false);
    expect(byId('env-context-limit').value).toBe('5');
    expect(status()).toContain('已保存');
  });

  it('stops the webhook when its address is replaced by one that is not valid', async () => {
    const store = await open({ sendTo: 'webhook-multipart', plugins: HOOKED });
    await set(URL_FIELD, 'hooks.example/x');
    expect(JSON.stringify(store.save.mock.lastCall)).not.toContain(HOOK);
    expect(byId(URL_FIELD).value).toBe('hooks.example/x');
    expect(byId(`${URL_FIELD}-error`).textContent).toContain('https://');
    const select = byId<HTMLSelectElement>('send-to');
    expect(select.value).toBe('ai-clipboard-som');
    expect([...select.options].find((o) => o.value === 'webhook-multipart')!.disabled).toBe(true);
    expect(status()).not.toContain('已保存');
    await set(URL_FIELD, 'https://b.example');
    expect(status()).toContain('已保存');
    expect(store.save.mock.lastCall?.[0]).toEqual({
      plugins: { 'webhook-multipart': { enabled: true, config: { url: 'https://b.example' } } },
    });
  });

  it('keeps the failure and the retry while another field is edited', async () => {
    let fail = () => {};
    const store = await open({ plugins: HOOKED }, PLUGIN_CATALOG, () =>
      store.save.mock.calls.length > 1
        ? Promise.resolve()
        : new Promise((_resolve, reject) => (fail = () => reject(new Error('quota')))),
    );
    await set(SOURCE, true);
    await set(TIMEOUT, '0');
    fail();
    await settle();
    expect(status()).toContain('保存失败');
    byId(TIMEOUT).dispatchEvent(new Event('input', { bubbles: true }));
    expect(status()).toContain('保存失败');
    root.querySelector<HTMLButtonElement>('.status button')!.click();
    await settle();
    expect(store.save.mock.lastCall?.[0].plugins['dom-hybrid-enricher']?.enabled).toBe(true);
    expect(root.querySelector('.status button')).toBeNull();
  });

  it('keeps the change and allows a retry when saving fails', async () => {
    let fails = true;
    const store = await open({}, PLUGIN_CATALOG, async () => {
      if (fails) throw new Error('quota');
    });
    await set(SOURCE, true);
    expect(status()).toContain('保存失败');
    expect(byId(SOURCE).checked).toBe(true);
    fails = false;
    root.querySelector<HTMLButtonElement>('.status button')!.click();
    await settle();
    expect(status()).toContain('已保存');
    expect(store.save.mock.calls[1]).toEqual(store.save.mock.calls[0]);
  });

  it('writes one at a time and ends with the newest state', async () => {
    const done: Array<() => void> = [];
    const store = await open({}, PLUGIN_CATALOG, () => new Promise((r) => void done.push(r)));
    await set(SOURCE, true);
    await set(SOURCE, false);
    await set('plugin-env-context', false);
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(status()).toBe('正在保存…');
    done[0]!();
    await settle();
    expect(store.save).toHaveBeenCalledTimes(2);
    expect(status()).toBe('正在保存…');
    done[1]!();
    await settle();
    expect(store.save).toHaveBeenCalledTimes(2);
    expect(store.save.mock.lastCall?.[0].plugins).toMatchObject({
      'dom-hybrid-enricher': { config: { sourceLocation: false } },
      'env-context': { enabled: false },
    });
    expect(status()).toContain('已保存');
  });
});

describe('loading', () => {
  it('shows progress, then an error with a retry that works', async () => {
    const load = vi.fn<SettingsStore['load']>().mockRejectedValueOnce(new Error('broken'));
    load.mockResolvedValue({ plugins: {} });
    const work = render({
      root,
      catalog: PLUGIN_CATALOG,
      settings: { load, update: async () => ({ plugins: {} }), onChange: () => undefined },
    });
    expect(root.textContent).toContain('正在读取设置');
    await work;
    expect(root.querySelector('[role=alert]')?.textContent).toContain('读取失败');
    root.querySelector('button')!.click();
    await settle();
    expect(byId('send-to')).not.toBeNull();
  });
});

describe('two open settings pages', () => {
  const two = async (stored: object) => {
    const area = fakeChrome().chrome.storage.local;
    await area.set({ settings: { version: 1, ...stored } });
    const pages = [document.createElement('main'), document.createElement('main')] as const;
    for (const page of pages) {
      await render({ root: page, catalog: PLUGIN_CATALOG, settings: createSettingsStore(area) });
    }
    const setIn = async (page: HTMLElement, id: string, value: string | boolean) => {
      root.replaceChildren(page);
      await set(id, value);
    };
    return { pages, setIn, load: createSettingsStore(area).load };
  };

  it('do not bring back what the other one removed', async () => {
    const { pages, setIn, load } = await two({ sendTo: 'webhook-multipart', plugins: HOOKED });
    await setIn(pages[0], URL_FIELD, '');
    await setIn(pages[1], 'plugin-env-context', false);
    expect(await load()).toEqual({
      plugins: {
        'webhook-multipart': { enabled: false, config: { url: '' } },
        'env-context': { enabled: false },
      },
    });
  });

  it('show each other\'s changes, but not over text that is being typed', async () => {
    const { pages, setIn } = await two({ plugins: HOOKED });
    const other = pages[1].querySelector<HTMLInputElement>(`#${URL_FIELD}`)!;
    await setIn(pages[0], URL_FIELD, 'https://b.example');
    expect(other.value).toBe('https://b.example');
    other.value = 'https://c';
    other.dispatchEvent(new Event('input', { bubbles: true }));
    await setIn(pages[0], URL_FIELD, HOOK);
    expect(other.value).toBe('https://c');
  });

  describe('offer a destination only as it is shown', () => {
    const TIMEOUT = 'webhook-multipart-timeoutSeconds';
    const OTHER = 'https://other.example/y';
    const parts = (page: HTMLElement) => {
      const select = page.querySelector<HTMLSelectElement>('#send-to')!;
      return {
        select,
        hook: [...select.options].find(({ value }) => value === 'webhook-multipart')!,
        url: page.querySelector<HTMLInputElement>(`#${URL_FIELD}`)!,
        timeout: page.querySelector<HTMLInputElement>(`#${TIMEOUT}`)!,
      };
    };
    const isInvalid = (control: HTMLElement) => control.hasAttribute('aria-invalid');

    it('when an address is refused here and then restored there', async () => {
      const { pages, setIn, load } = await two({ sendTo: 'webhook-multipart', plugins: HOOKED });
      const here = parts(pages[0]);
      await setIn(pages[0], URL_FIELD, 'hooks.example/x');
      // What has to be corrected survives its own write and changes of anything else.
      await setIn(pages[1], 'plugin-env-context', false);
      expect([here.url.value, isInvalid(here.url), here.hook.disabled]).toEqual([
        'hooks.example/x',
        true,
        true,
      ]);
      await setIn(pages[1], URL_FIELD, OTHER);
      expect([here.url.value, isInvalid(here.url), here.hook.disabled]).toEqual([OTHER, false, false]);
      expect(pages[0].querySelector(`#${URL_FIELD}-error`)!.textContent).toBe('');
      await setIn(pages[0], 'send-to', 'webhook-multipart');
      expect((await load()).sendTo).toBe('webhook-multipart');
    });

    it('when an address is changed there and then refused here', async () => {
      const { pages, setIn, load } = await two({ plugins: HOOKED });
      await setIn(pages[1], URL_FIELD, OTHER);
      await setIn(pages[0], URL_FIELD, 'nope');
      for (const page of pages) expect(parts(page).hook.disabled).toBe(true);
      expect(parts(pages[1]).url.value).toBe('');
      await setIn(pages[0], 'send-to', 'webhook-multipart');
      expect((await load()).sendTo).toBeUndefined();
    });

    it('when the address changes there while one is being typed here', async () => {
      const { pages, setIn, load } = await two({ plugins: HOOKED });
      const here = parts(pages[0]);
      root.replaceChildren(pages[0]);
      here.url.value = 'https://half';
      here.url.dispatchEvent(new Event('input', { bubbles: true }));
      expect(here.hook.disabled).toBe(true);
      await setIn(pages[1], URL_FIELD, OTHER);
      expect([here.url.value, here.hook.disabled]).toEqual(['https://half', true]);
      await setIn(pages[0], 'send-to', 'webhook-multipart');
      expect((await load()).sendTo).toBeUndefined();
      // Left without a change of its own: what is stored appears, and only then counts.
      here.url.dispatchEvent(new Event('blur'));
      here.url.dispatchEvent(new Event('focusout', { bubbles: true }));
      expect([here.url.value, here.hook.disabled]).toEqual([OTHER, false]);
    });

    it('when any other setting of the destination is refused', async () => {
      const { pages, setIn, load } = await two({ plugins: HOOKED });
      const here = parts(pages[0]);
      await setIn(pages[0], TIMEOUT, '0');
      expect(here.hook.textContent).toContain('高级');
      await setIn(pages[0], 'send-to', 'webhook-multipart');
      expect((await load()).sendTo).toBeUndefined();
      expect(parts(pages[1]).hook.disabled).toBe(false);
      await setIn(pages[1], TIMEOUT, '45');
      expect([here.timeout.value, isInvalid(here.timeout), here.hook.disabled]).toEqual(['45', false, false]);
    });

    it('and do not call saved what was refused here and then set there', async () => {
      const { pages, setIn } = await two({ plugins: HOOKED });
      await setIn(pages[0], TIMEOUT, '0');
      await setIn(pages[0], SOURCE, true);
      expect(status()).toBe('没有全部保存，请看标红的那一项。');
      await setIn(pages[1], TIMEOUT, '45');
      root.replaceChildren(pages[0]);
      expect([parts(pages[0]).timeout.value, status()]).toEqual(['45', '']);
    });

    it('but always show the one that applies', async () => {
      const { pages, setIn } = await two({ plugins: HOOKED });
      const here = parts(pages[0]);
      await setIn(pages[0], TIMEOUT, '0');
      await setIn(pages[1], 'send-to', 'webhook-multipart');
      expect([here.select.value, here.hook.disabled]).toEqual(['webhook-multipart', true]);
    });

    it('and drop a choice whose address was replaced before it was stored', async () => {
      const area = fakeChrome().chrome.storage.local;
      await area.set({ settings: { version: 1, plugins: HOOKED } });
      const store = createSettingsStore(area);
      const elsewhere = (latest: Settings): Settings => ({
        ...latest,
        plugins: { 'webhook-multipart': { enabled: true, config: { url: OTHER } } },
      });
      const settings: SettingsStore = {
        ...store,
        // Another page is faster by one write.
        update: async (change) => store.update((latest) => change(elsewhere(latest))),
      };
      await render({ root, catalog: PLUGIN_CATALOG, settings });
      await set('send-to', 'webhook-multipart');
      expect((await store.load()).sendTo).toBeUndefined();
      expect(byId(URL_FIELD).value).toBe(OTHER);
      expect(byId('send-to-error').textContent).toContain('没有改成');
      expect(status()).not.toContain('已保存');
    });

    describe('and say so when the chosen one applies, but as it was set on another page', () => {
      const THERE = 'https://hooks.example/y';
      const CONFLICT = '和你选的时候不一样';
      const UNSAVED = '没有全部保存，请看标红的那一项。';
      const note = () => byId('send-to-error').textContent;
      type How = {
        /** Changed here after choosing, before the write goes on. */
        then?: ReadonlyArray<readonly [id: string, value: string | boolean]>;
        /** A write on its way keeps the choice waiting, so that it is written with what follows. */
        together?: boolean;
        /** This page hears of no write, its own included, before it is told the `news`. */
        held?: boolean;
        /** The other page chooses the webhook before it stores the address, not after. */
        chosenFirst?: boolean;
        /** What this page reads once it is open is answered only when the next of `reads` is called. */
        slow?: boolean;
        /** Stored before either page opens. */
        stored?: Partial<Settings>;
        catalog?: readonly PluginMeta[];
      };
      /** Two pages. Every write of this one waits until it may `go`, or until all of them are `free`. */
      const pair = async ({ held, chosenFirst, slow, stored, catalog = PLUGIN_CATALOG }: How = {}) => {
        const area = fakeChrome().chrome.storage.local;
        await area.set({ settings: { version: 1, plugins: HOOKED, ...stored } });
        const store = createSettingsStore(area);
        const gates: Array<() => void> = [];
        let waits = true;
        const news: Array<() => void> = [];
        const reads: Array<() => void> = [];
        let isOpen = false;
        const settings: SettingsStore = {
          ...store,
          load: async () => {
            const read = await store.load();
            if (slow && isOpen) await new Promise<void>((answer) => reads.push(answer));
            return read;
          },
          update: async (by) => {
            if (waits) await new Promise<void>((open) => gates.push(open));
            return store.update(by);
          },
          ...(held && {
            onChange: (hear) => store.onChange((latest) => void news.push(() => hear(latest))),
          }),
        };
        const other = document.createElement('main');
        await render({ root, catalog, settings });
        isOpen = true;
        await render({ root: other, catalog, settings: store });
        /** The other page stores `url` and chooses the webhook, in one of two orders. */
        const there = async (url: string) => {
          document.body.replaceChildren(other);
          if (chosenFirst) await set('send-to', 'webhook-multipart');
          await set(URL_FIELD, url);
          if (!chosenFirst) await set('send-to', 'webhook-multipart');
          document.body.replaceChildren(root);
        };
        const go = async () => {
          gates.shift()!();
          await settle();
        };
        const free = async () => {
          while (gates.length > 0) await go();
          waits = false;
        };
        return { store, news, reads, there, go, free };
      };
      /** Chosen here while the write waits. Another page stores `url` and makes the same choice first. */
      const chooseAfter = async (url: string, how: How = {}) => {
        const { store, news, there, free } = await pair(how);
        if (how.together) await set(SOURCE, true);
        await set('send-to', 'webhook-multipart');
        for (const [id, value] of how.then ?? []) await set(id, value);
        await there(url);
        await free();
        for (const hear of news.splice(0)) hear();
        await settle();
        return store;
      };
      const urlIn = async (store: SettingsStore) =>
        (await store.load()).plugins['webhook-multipart']?.config?.url;
      const moveTo = (url: string) => (latest: Settings) => ({
        ...latest,
        plugins: { ...latest.plugins, 'webhook-multipart': { enabled: true, config: { url } } },
      });

      const ELSE = [
        ['the timeout', TIMEOUT, '45', { 'webhook-multipart': { config: { timeoutSeconds: 45 } } }],
        [
          'the picture without numbers',
          'webhook-multipart-includeCleanImage',
          false,
          { 'webhook-multipart': { config: { includeCleanImage: false } } },
        ],
        [
          'the pictures of the places',
          'webhook-multipart-includeCrops',
          false,
          { 'webhook-multipart': { config: { includeCrops: false } } },
        ],
        ['the environment', 'plugin-env-context', false, { 'env-context': { enabled: false } }],
        [
          'what another destination does',
          'ai-clipboard-som-action',
          'download',
          { 'ai-clipboard-som': { config: { action: 'download' } } },
        ],
      ] as const;
      describe.each<[string, How]>([
        ['in a write of its own', {}],
        ['hearing of every write only afterwards', { held: true }],
        ['hearing as late of a choice made there before the address', { held: true, chosenFirst: true }],
      ])('whatever else is changed here meanwhile, %s', (_name, how) => {
        it.each(ELSE)('%s', async (_what, id, value, kept) => {
          const store = await chooseAfter(THERE, { ...how, then: [[id, value]] });
          const { sendTo, plugins } = await store.load();
          expect([sendTo, await urlIn(store)]).toEqual(['webhook-multipart', THERE]);
          expect(plugins).toMatchObject(kept);
          expect(note()).toContain(CONFLICT);
          expect(status()).toBe(UNSAVED);
        });

        it.each(ELSE)('and nothing when the address is the same there: %s', async (_what, id, value, kept) => {
          const store = await chooseAfter(HOOK, { ...how, then: [[id, value]] });
          const { sendTo, plugins } = await store.load();
          expect([sendTo, await urlIn(store)]).toEqual(['webhook-multipart', HOOK]);
          expect(plugins).toMatchObject(kept);
          expect(note()).toBe('');
          expect(status()).toContain('已保存');
        });
      });

      it('whatever else is changed here afterwards, or typed', async () => {
        const store = await chooseAfter(THERE);
        await set(TIMEOUT, '45');
        expect((await store.load()).plugins['webhook-multipart']?.config?.timeoutSeconds).toBe(45);
        expect([note(), status()]).toEqual([expect.stringContaining(CONFLICT), UNSAVED]);
        byId(TIMEOUT).dispatchEvent(new Event('input', { bubbles: true }));
        expect(status()).toContain('还没有保存');
        byId(TIMEOUT).dispatchEvent(new Event('blur'));
        byId(TIMEOUT).dispatchEvent(new Event('focusout', { bubbles: true }));
        expect([note(), status()]).toEqual([expect.stringContaining(CONFLICT), UNSAVED]);
      });

      it('and whatever it is set to there next, unless that is what was chosen', async () => {
        const store = await chooseAfter(THERE);
        await store.update(moveTo('https://hooks.example/z'));
        await settle();
        expect([note(), status()]).toEqual([expect.stringContaining(CONFLICT), UNSAVED]);
        await store.update(moveTo(HOOK));
        await settle();
        expect([note(), status()]).toEqual(['', '']);
      });

      it('and while another destination applies for a time, to be said again after it', async () => {
        const store = await chooseAfter(THERE);
        await store.update((latest) => ({ ...latest, sendTo: 'ai-clipboard-som' }));
        await settle();
        expect([note(), status()]).toEqual(['', '']);
        await store.update((latest) => ({ ...latest, sendTo: 'webhook-multipart' }));
        await settle();
        expect([note(), status()]).toEqual([expect.stringContaining(CONFLICT), UNSAVED]);
      });

      describe.each<[string, How]>([
        ['of the address, with the choice still to come', {}],
        ['of the choice, with the address still to come', { chosenFirst: true }],
      ])('and when the first news from there come between two writes of this page: %s', (_name, how) => {
        /** Late news say what was stored at their time, which the second write goes on from here. */
        const between = async (url: string, id: string, value: string | boolean) => {
          const { store, news, there, go } = await pair({ ...how, held: true });
          await set('send-to', 'webhook-multipart');
          await set(id, value);
          await there(url);
          await go();
          news.shift()!();
          await go();
          for (const hear of news.splice(0)) hear();
          await settle();
          return store;
        };

        it.each(ELSE)('%s', async (_what, id, value, kept) => {
          const store = await between(THERE, id, value);
          expect(await urlIn(store)).toBe(THERE);
          expect((await store.load()).plugins).toMatchObject(kept);
          expect([note(), status()]).toEqual([expect.stringContaining(CONFLICT), UNSAVED]);
        });

        it.each(ELSE)('and nothing when the address is the same there: %s', async (_what, id, value, kept) => {
          const store = await between(HOOK, id, value);
          expect(await urlIn(store)).toBe(HOOK);
          expect((await store.load()).plugins).toMatchObject(kept);
          expect([note(), status()]).toEqual(['', expect.stringContaining('已保存')]);
        });
      });

      it('and when a read from before the address was stored there is answered late', async () => {
        const { store, reads, there, go } = await pair({ chosenFirst: true, slow: true });
        await set('send-to', 'webhook-multipart');
        await set(TIMEOUT, '45');
        await there(THERE);
        await go();
        reads.shift()?.();
        await settle();
        await go();
        while (reads.length > 0) {
          reads.shift()!();
          await settle();
        }
        expect(await urlIn(store)).toBe(THERE);
        expect([note(), status()]).toEqual([expect.stringContaining(CONFLICT), UNSAVED]);
      });

      it('and not at all once the address is taken away here, which gives the choice up', async () => {
        const store = await chooseAfter(THERE);
        await set(URL_FIELD, '');
        expect([byId('send-to').value, note()]).toEqual(['ai-clipboard-som', '']);
        await store.update((latest) => ({ ...moveTo(THERE)(latest), sendTo: 'webhook-multipart' }));
        await settle();
        expect([byId('send-to').value, note()]).toEqual(['webhook-multipart', '']);
      });

      describe('and when taking the address away here makes another one apply', () => {
        const stored = { sendTo: 'webhook-multipart' };
        const withConfig = (id: string, config: Record<string, unknown>) => (latest: Settings) => ({
          ...latest,
          plugins: { ...latest.plugins, [id]: { ...latest.plugins[id], config } },
        });
        /** Chosen here, then the address is taken away, while the choice is set differently there. */
        const leaveFor = async (id: string, there: (latest: Settings) => Settings, how: How = {}) => {
          const { store, free } = await pair({ ...how, stored });
          await set('send-to', id);
          await set(URL_FIELD, '');
          await store.update(there);
          await free();
          expect((await store.load()).sendTo).toBeUndefined();
          expect(byId('send-to').value).toBe('ai-clipboard-som');
          expect(status()).toBe(UNSAVED);
        };

        it('the refused one, set as it was not seen', async () => {
          await leaveFor('ai-clipboard-som', withConfig('ai-clipboard-som', { action: 'download' }));
          expect(note()).toContain(CONFLICT);
        });

        it('or a third one, so that the choice is as refused as before', async () => {
          const tone = { type: 'string', title: 'Tone', default: 'plain' } as const;
          const catalog = PLUGIN_CATALOG.map((plugin) =>
            plugin.id === 'image-edit-prompt'
              ? { ...plugin, configSchema: { type: 'object', properties: { tone } } as const }
              : plugin,
          );
          await leaveFor('image-edit-prompt', withConfig('image-edit-prompt', { tone: 'warm' }), {
            catalog,
          });
          expect(note()).toContain('没有改成');
        });
      });

      it.each<[string, How]>([
        ['after the choice', {}],
        ['in the same write', { together: true }],
      ])('but not when the address was changed here as well, %s: it is the later one', async (_name, how) => {
        const mine = 'https://hooks.example/z';
        const store = await chooseAfter(THERE, { ...how, then: [[URL_FIELD, mine]] });
        expect([(await store.load()).sendTo, await urlIn(store)]).toEqual(['webhook-multipart', mine]);
        expect(note()).toBe('');
        expect(status()).toContain('已保存');
      });

      it('until it is set differently again', async () => {
        const store = await chooseAfter(THERE);
        expect(await store.load()).toEqual({
          sendTo: 'webhook-multipart',
          plugins: { 'webhook-multipart': { enabled: true, config: { url: THERE } } },
        });
        expect([byId('send-to').value, byId(URL_FIELD).value]).toEqual(['webhook-multipart', THERE]);
        expect(note()).toContain('和你选的时候不一样');
        expect(status()).toBe('没有全部保存，请看标红的那一项。');

        // Neither the one that was chosen nor the one from there: the user has set it here now.
        const mine = 'https://hooks.example/z';
        await set(URL_FIELD, mine);
        expect(await urlIn(store)).toBe(mine);
        expect(note()).toBe('');
        expect(status()).toContain('已保存');
      });

      it('but not when it is set the same there', async () => {
        const store = await chooseAfter(HOOK);
        expect(await store.load()).toEqual({ sendTo: 'webhook-multipart', plugins: HOOKED });
        expect(note()).toBe('');
        expect(status()).toContain('已保存');
      });
    });

    describe('and say so when a choice is not taken on the second try', () => {
      afterEach(() => void vi.useRealTimers());
      const ACTION = 'ai-clipboard-som-action';
      const note = () => byId('send-to-error').textContent;
      /** Chosen here, not stored. `retry` tries again once `change` has arrived from another page. */
      const failed = async (choices: readonly string[]) => {
        const area = fakeChrome().chrome.storage.local;
        await area.set({ settings: { version: 1, sendTo: 'webhook-multipart', plugins: HOOKED } });
        const store = createSettingsStore(area);
        let fails = true;
        const update: SettingsStore['update'] = (by) =>
          fails ? Promise.reject(new Error('quota')) : store.update(by);
        await render({ root, catalog: PLUGIN_CATALOG, settings: { ...store, update } });
        for (const id of choices) await set('send-to', id);
        expect(status()).toContain('保存失败');
        const retry = async (change: (latest: Settings) => Settings) => {
          await store.update(change);
          fails = false;
          root.querySelector<HTMLButtonElement>('.status button')!.click();
        };
        return { store, retry };
      };
      const retryAfter = async (
        choices: readonly string[],
        change: (latest: Settings) => Settings,
      ) => {
        const { store, retry } = await failed(choices);
        await retry(change);
        await settle();
        return store;
      };
      const downloads = (latest: Settings): Settings => ({
        ...latest,
        plugins: { ...latest.plugins, 'ai-clipboard-som': { config: { action: 'download' } } },
      });

      it('until the user chooses again', async () => {
        const store = await retryAfter(['ai-clipboard-som'], downloads);
        const kept = { 'ai-clipboard-som': { config: { action: 'download' } } };
        expect(await store.load()).toMatchObject({ sendTo: 'webhook-multipart', plugins: kept });
        expect([byId('send-to').value, byId(ACTION).value]).toEqual(['webhook-multipart', 'download']);
        expect(note()).toContain('没有改成');
        expect(status()).toBe('没有全部保存，请看标红的那一项。');

        // Saving something else does not make it true.
        await set(SOURCE, true);
        expect(note()).toContain('没有改成');
        expect(status()).not.toContain('已保存');

        await set('send-to', 'ai-clipboard-som');
        expect(await store.load()).toMatchObject({ sendTo: 'ai-clipboard-som', plugins: kept });
        expect([note(), byId('send-to').value]).toEqual(['', 'ai-clipboard-som']);
        expect(status()).toContain('已保存');
      });

      it('and in other words when another page makes that choice, set its own way', async () => {
        const store = await retryAfter(['ai-clipboard-som'], downloads);
        await store.update((latest) => ({ ...latest, sendTo: 'ai-clipboard-som' }));
        await settle();
        expect([byId('send-to').value, byId(ACTION).value]).toEqual(['ai-clipboard-som', 'download']);
        expect(note()).toContain('和你选的时候不一样');
        expect(status()).toBe('没有全部保存，请看标红的那一项。');
      });

      it('unless the user has chosen again before that was known', async () => {
        const area = fakeChrome().chrome.storage.local;
        await area.set({ settings: { version: 1, sendTo: 'webhook-multipart', plugins: HOOKED } });
        const store = createSettingsStore(area);
        let resume = () => {};
        const paused = new Promise<void>((resolve) => (resume = resolve));
        const update: SettingsStore['update'] = async (by) => {
          await paused;
          return store.update(by);
        };
        await render({ root, catalog: PLUGIN_CATALOG, settings: { ...store, update } });
        await set('send-to', 'ai-clipboard-som');
        await set('send-to', 'webhook-multipart');
        await store.update(downloads);
        resume();
        await settle();
        expect((await store.load()).sendTo).toBe('webhook-multipart');
        expect(note()).toBe('');
        expect(status()).toContain('已保存');
      });

      it('unless a later choice was taken', async () => {
        const store = await retryAfter(['ai-clipboard-som', 'image-edit-prompt'], downloads);
        expect((await store.load()).sendTo).toBe('image-edit-prompt');
        expect(note()).toBe('');
        expect(status()).toContain('已保存');
      });

      it.each([0, 3999])(
        'and not any more, nor as saved, when another page decides %i ms later',
        async (ms) => {
          const { store, retry } = await failed(['ai-clipboard-som']);
          vi.useFakeTimers();
          await retry(downloads);
          await vi.advanceTimersByTimeAsync(0);
          expect(status()).toBe('没有全部保存，请看标红的那一项。');
          await vi.advanceTimersByTimeAsync(ms);
          await store.update((latest) => ({ ...latest, sendTo: 'image-edit-prompt' }));
          await vi.advanceTimersByTimeAsync(0);
          expect([note(), byId('send-to').value]).toEqual(['', 'image-edit-prompt']);
          expect(status()).toBe('');
        },
      );

      it('nor as saved once a text field is left that was typed in all the while', async () => {
        const { store, retry } = await failed(['ai-clipboard-som']);
        const typed = byId(URL_FIELD);
        typed.dispatchEvent(new Event('input', { bubbles: true }));
        await retry(downloads);
        await settle();
        expect(status()).toContain('还没有保存');
        await store.update((latest) => ({ ...latest, sendTo: 'image-edit-prompt' }));
        await settle();
        typed.dispatchEvent(new Event('blur'));
        typed.dispatchEvent(new Event('focusout', { bubbles: true }));
        expect(status()).toBe('');
      });
    });
  });
});

describe('languages', () => {
  const HAN = /[\u4e00-\u9fff]/;
  const TIMEOUT = 'webhook-multipart-timeoutSeconds';
  const WITH_HOOK = { sendTo: 'webhook-multipart', plugins: HOOKED };
  const plain = (text: string | null | undefined) => (text ?? '').replace(/\u00a0/g, ' ');
  /** With what closed parts hold: the user can open them. */
  const everything = () => [document.title, root.textContent ?? ''].join('\n');

  it('speaks English from top to bottom, also where the catalog has Chinese only', async () => {
    language = 'en';
    await open(WITH_HOOK);
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('pinmark settings');
    expect(everything()).not.toMatch(HAN);
    expect(root.textContent).toContain('Visible area only');
    expect(root.querySelector('summary')?.textContent).toBe('Advanced');
    expect(root.querySelector(`label[for=${TIMEOUT}]`)?.textContent).toBe('Timeout (seconds)');
    expect(root.querySelector('label[for=plugin-env-context]')?.textContent).toBe(
      'Browser and environment details',
    );
  });

  it('speaks Chinese from top to bottom', async () => {
    await open(WITH_HOOK);
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(document.title).toBe('pinmark 设置');
    expect(root.querySelector('summary')?.textContent).toBe('高级');
    expect(root.querySelector(`label[for=${TIMEOUT}]`)?.textContent).toBe('超时时间（秒）');
    expect(root.querySelector('label[for=send-to]')?.textContent).toBe('默认输出方式');
  });

  it.each(['en', 'zh'] as const)('calls the button what the layer calls it (%s)', async (spoken) => {
    language = spoken;
    await open(WITH_HOOK);
    const { action } = layerStringsFor(spoken).delivery.send;
    expect(plain(byId('send-to-hint').textContent)).toMatch(
      spoken === 'en' ? `becomes “${action}”` : `变成「${action}」`,
    );
  });

  it.each([
    ['zh-CN', 'zh-CN', '正在读取设置…'],
    ['en-GB', 'en', 'Loading settings…'],
  ])('goes by the browser when nothing else is said (%s)', async (browser, locale, loading) => {
    vi.stubGlobal('navigator', { language: browser });
    document.documentElement.lang = '';
    const none = { plugins: {} };
    const settings = { load: async () => none, update: async () => none, onChange: () => undefined };
    const work = renderOptions({ root, catalog: PLUGIN_CATALOG, settings, menuLanguage: 'auto' });
    expect(root.textContent).toContain(loading);
    expect(document.documentElement.lang).toBe(locale);
    await work;
  });

  // `interface`: a folder of `_locales`. `pages`: what `navigator` names first.
  it.each([
    { interface: 'en', pages: 'zh-CN', locale: 'zh-CN' },
    { interface: 'zh_CN', pages: 'en-US', locale: 'en' },
    { interface: 'zh_TW', pages: 'zh-TW', locale: 'zh-CN' },
  ])('quotes the menu as the browser shows it ($interface) on a page in $pages', async (browser) => {
    const fake = fakeChrome();
    fake.state.locale = browser.interface;
    vi.stubGlobal('navigator', { language: browser.pages });
    const menu = registeredMenu(fake);
    const none = { plugins: {} };
    const settings = { load: async () => none, update: async () => none, onChange: () => undefined };
    const menuLanguage = manifestLanguage(fake.chrome);
    await renderOptions({ root, catalog: PLUGIN_CATALOG, settings, menuLanguage });
    expect(document.documentElement.lang).toBe(browser.locale);
    const how = root.querySelector('.intro p')!.textContent;
    expect(how).toMatch(browser.locale === 'en' ? /^On a web page, click/ : /^在网页上点击/);
    expect(how).toContain(browser.locale === 'en' ? `choose “${menu}” from` : `选「${menu}」`);
  });

  describe('in English', () => {
    beforeEach(() => (language = 'en'));

    it('shows progress, then an error with a retry that stays English', async () => {
      const load = vi.fn<SettingsStore['load']>().mockRejectedValueOnce(new Error('broken'));
      load.mockRejectedValueOnce(new Error('broken')).mockResolvedValue({ plugins: {} });
      const work = render({
        root,
        catalog: PLUGIN_CATALOG,
        settings: { load, update: async () => ({ plugins: {} }), onChange: () => undefined },
      });
      expect(root.textContent).toContain('Loading settings…');
      await work;
      for (const _again of [1, 2]) {
        const alert = root.querySelector('[role=alert]')!;
        expect(alert.textContent).toBe('The settings could not be loaded. Nothing was changed.Load again');
        alert.querySelector('button')!.click();
        await settle();
      }
      expect(byId('send-to')).not.toBeNull();
      expect(everything()).not.toMatch(HAN);
    });

    it('says so when there is nothing to configure', async () => {
      await open({}, []);
      expect(root.textContent).toContain('There is nothing to set up.');
    });

    it('explains a refused value next to the field', async () => {
      await open({ plugins: HOOKED });
      await set(TIMEOUT, '0');
      expect(byId(`${TIMEOUT}-error`).textContent).toBe(
        'Enter a whole number from 1 to 300. This setting is not saved yet.',
      );
      await set(SOURCE, true);
      expect(status()).toBe('Not everything was saved. See the field marked in red.');
      await set(URL_FIELD, 'hooks.example');
      expect(byId(`${URL_FIELD}-error`).textContent).toMatch(
        /^Enter a full address .*\. Sending to a webhook works only once this is right\.$/,
      );
      expect(everything()).not.toMatch(HAN);
    });

    it('tells what has to be done before an output can be chosen', async () => {
      await open();
      const hook = () =>
        [...byId<HTMLSelectElement>('send-to').options].find((o) => o.value === 'webhook-multipart')!;
      expect(hook().textContent).toBe('Send to a webhook (enter the address first)');
      await set(URL_FIELD, HOOK);
      expect(hook().textContent).toBe('Send to a webhook');
      await set(TIMEOUT, '0');
      expect(hook().textContent).toBe('Send to a webhook (fix the settings under “Advanced” first)');
      expect(plain(byId('send-to-hint').textContent)).toMatch(
        /^Makes a numbered screenshot .* After copying, you paste it into your AI chat\. You can preview it and switch before you confirm\.$/,
      );
    });

    it('reports saving, saved and failed', async () => {
      let fails = false;
      const done: Array<() => void> = [];
      await open({}, PLUGIN_CATALOG, () =>
        fails ? Promise.reject(new Error('quota')) : new Promise((r) => void done.push(r)),
      );
      await set(SOURCE, true);
      expect(status()).toBe('Saving…');
      done[0]!();
      await settle();
      expect(status()).toBe('Saved. It applies the next time you annotate.');
      byId(URL_FIELD).dispatchEvent(new Event('input', { bubbles: true }));
      expect(status()).toBe('Not saved yet. It is saved when you press Enter or leave the field.');
      fails = true;
      await set(SOURCE, false);
      expect(status()).toBe('Saving failed. The previous settings still apply.Save again');
    });
  });
});

describe('settings store', () => {
  it('returns what was saved', async () => {
    const store = createSettingsStore(fakeChrome().chrome.storage.local);
    expect(await store.load()).toEqual({ plugins: {} });
    const settings = {
      sendTo: 'x',
      plugins: { 'env-context': { enabled: false }, x: { config: { a: 1 } } },
    };
    expect(await store.update(() => settings)).toEqual(settings);
    expect(await store.load()).toEqual(settings);
  });

  it.each([
    [undefined, {}],
    [null, {}],
    ['x', {}],
    [{ plugins: [], sendTo: 1 }, {}],
    [{ plugins: { a: 1, b: { enabled: 'yes', config: [] }, c: { enabled: true } } }, { b: {}, c: { enabled: true } }],
  ])('ignores broken data %j', (raw, plugins) => {
    expect(parseSettings(raw)).toEqual({ plugins });
  });
});

describe('outputRoles', () => {
  const all = ['image-edit-prompt', 'ai-clipboard-som', 'screenshot-export', 'webhook-multipart'];
  const [prompt, som, plain, hook] = all;
  it.each([
    ['the default', all, undefined, { send: som, text: som }],
    ['the saved one', all, prompt, { send: prompt, text: prompt }],
    ['text from elsewhere for the webhook', all, hook, { send: hook, text: som }],
    ['no plain screenshot', all, plain, { send: som, text: som }],
    ['the default for an unknown one', all, 'gone', { send: som, text: som }],
    ['the first one without the default', [plain!, prompt!], 'gone', { send: prompt, text: prompt }],
    ['no text when nothing produces it', [plain!, hook!], undefined, { send: hook }],
    ['nothing out of a plain screenshot', [plain!], plain, {}],
    ['nothing out of nothing', [], hook, {}],
  ])('takes %s', (_name, available, sendTo, expected) => {
    expect(outputRoles(available, sendTo)).toEqual(expected);
  });
});

describe('repairSettings', () => {
  it('drops broken values of known plugins and nothing else', () => {
    const plugins = {
      'webhook-multipart': { enabled: true, config: { url: HOOK, timeoutSeconds: 0 } },
      'ai-clipboard-som': { config: { action: 'gone' } },
      unknown: { config: { a: 1 } },
      'env-context': { enabled: false },
    };
    expect(repairSettings({ sendTo: 'x', plugins })).toEqual({
      sendTo: 'x',
      plugins: { ...plugins, ...HOOKED, 'ai-clipboard-som': { config: {} } },
    });
  });

  it('keeps the way to correct them open', async () => {
    const config = { url: HOOK, timeoutSeconds: 0 };
    await open({ plugins: { 'webhook-multipart': { enabled: true, config } } });
    const field = byId('webhook-multipart-timeoutSeconds');
    expect(field.value).toBe('30');
    expect(field.closest('li')!.hidden).toBe(false);
  });
});
