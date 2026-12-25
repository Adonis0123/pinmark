import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';

type Listener = (...args: never[]) => unknown;

function event() {
  const listeners: Listener[] = [];
  return {
    addListener: (listener: Listener) => void listeners.push(listener),
    emit: (...args: unknown[]) => listeners.map((l) => (l as (...a: unknown[]) => unknown)(...args)),
  };
}

/** Copies on both sides like the real one, so shared object references cannot hide a bug. */
function storageArea() {
  const data = new Map<string, unknown>();
  const onChanged = event();
  return {
    data,
    onChanged,
    get: vi.fn(async (keys: string | null) => {
      const found = keys === null ? [...data] : data.has(keys) ? [[keys, data.get(keys)]] : [];
      return structuredClone(Object.fromEntries(found as Array<[string, unknown]>));
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) {
        const newValue = JSON.parse(JSON.stringify(v));
        data.set(k, newValue);
        onChanged.emit({ [k]: { newValue: structuredClone(newValue) } });
      }
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of [keys].flat()) data.delete(key);
    }),
  };
}

/** Header of a 2880 x 1724 PNG; nothing decodes the rest. */
export const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x0b,
  0x40, 0, 0, 0x06, 0xbc,
]);
const DATA_URL = `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`;

// Not through `new URL`: under happy-dom that is the one of the page, which loses the folder.
const LOCALES = join(dirname(fileURLToPath(import.meta.url)), '../public/_locales');
const DEFAULT_LOCALE = 'en';

/**
 * A message as the browser gives it: from the files that the extension ships, and from those of
 * the default language when its own has no folder.
 */
function message(locale: string, key: string): string {
  const path = (folder: string) => join(LOCALES, folder, 'messages.json');
  const file = existsSync(path(locale)) ? path(locale) : path(DEFAULT_LOCALE);
  const messages: Record<string, { message: string } | undefined> = JSON.parse(readFileSync(file, 'utf8'));
  return messages[key]?.message ?? '';
}

export const TAB = 7;
export const WINDOW = 1;

export function fakeChrome() {
  /** `locale`: the language of the browser's interface, named as a folder of `_locales` would be. */
  const state = { active: TAB, documentId: 'doc-1', locale: 'en' };
  const listeners = {
    clicked: event(),
    command: event(),
    menu: event(),
    installed: event(),
    startup: event(),
    message: event(),
    activated: event(),
    updated: event(),
    removed: event(),
    alarm: event(),
  };
  const alarms = new Map<string, { name: string }>();
  const api = {
    runtime: {
      id: 'ext-id',
      getURL: (path: string) => `chrome-extension://ext-id/${path.replace(/^\//, '')}`,
      onInstalled: listeners.installed,
      onStartup: listeners.startup,
      onMessage: listeners.message,
    },
    action: {
      onClicked: listeners.clicked,
      setBadgeText: vi.fn(async () => undefined),
      setTitle: vi.fn(async () => undefined),
      setPopup: vi.fn(async (_details: { tabId: number; popup: string }) => undefined),
      openPopup: vi.fn(async () => undefined),
    },
    i18n: {
      getMessage: (key: string) => message(state.locale, key),
      getUILanguage: () => state.locale.replace('_', '-'),
    },
    commands: { onCommand: listeners.command },
    contextMenus: {
      onClicked: listeners.menu,
      removeAll: vi.fn((done: () => void) => done()),
      create: vi.fn<(menu: { id: string; title: string }, done: () => void) => void>(),
    },
    alarms: {
      onAlarm: listeners.alarm,
      get: vi.fn(async (name: string) => alarms.get(name)),
      create: vi.fn(async (name: string) => void alarms.set(name, { name })),
    },
    storage: { session: storageArea(), local: storageArea() },
    scripting: {
      executeScript: vi.fn<
        (script: object) => Promise<Array<{ frameId: number; documentId: string; result?: unknown }>>
      >(async () => [{ frameId: 0, documentId: state.documentId }]),
    },
    tabs: {
      onActivated: listeners.activated,
      onUpdated: listeners.updated,
      onRemoved: listeners.removed,
      get: vi.fn(async (id: number) => ({ id, windowId: WINDOW })),
      query: vi.fn(async () => [{ id: state.active, windowId: WINDOW }]),
      create: vi.fn(async () => ({})),
      getZoom: vi.fn(async () => 1.25),
      captureVisibleTab: vi.fn(async () => DATA_URL),
      sendMessage: vi.fn<(tabId: number, message: { type: string }, options: object) => Promise<unknown>>(),
    },
  };
  return {
    api,
    chrome: api as unknown as typeof chrome,
    state,
    listeners,
    /** The user goes to another tab; ids are what Chrome reports afterwards. */
    switchTo(tabId: number) {
      state.active = tabId;
      listeners.activated.emit({ tabId, windowId: WINDOW });
    },
    navigate(tabId: number, documentId: string) {
      if (tabId === TAB) state.documentId = documentId;
      listeners.updated.emit(tabId, { status: 'loading' });
    },
  };
}
export type FakeChrome = ReturnType<typeof fakeChrome>;

/** Wider than in `PAGE_REPORT`: the field moved while the screenshot was taken. */
export const RECHECKED = [{ x: 10, y: 10, w: 20, h: 5 }, { x: 10, y: 30, w: 20, h: 5 }];

/** Areas the second scan could not look into. */
export const UNCHECKED = [{ x: 50, y: 20, w: 30, h: 10 }];

export const PAGE_REPORT = {
  ok: true,
  metrics: {
    viewport: { w: 1309.09, h: 783.636 },
    dpr: 2.2,
    scrollX: 0,
    scrollY: 120.5,
    pageUrl: 'https://shop.example/list',
    pageTitle: 'List',
  },
  sensitiveRects: [{ x: 10, y: 10, w: 20, h: 5 }],
  environment: {
    browser: { name: 'Chrome', version: '159' },
    os: { name: 'macOS', platform: 'MacIntel' },
    language: 'zh-CN',
    timeZone: 'Asia/Shanghai',
    viewport: { w: 1309, h: 783 },
    screen: { w: 1920, h: 1080 },
    dpr: 2.2,
    url: 'https://shop.example/list',
    title: 'List',
  },
};
