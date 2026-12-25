// @vitest-environment happy-dom
import type { AnnotationSession } from '@ua/core';
import { stringsFor as layerStringsFor } from '@ua/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeChrome } from '../../test/fake-chrome.js';
import { registeredMenu } from '../../test/worker-menu.js';
import { manifestLanguage } from '../strings.js';
import type { WelcomeDeps } from './app.js';
import { renderWelcome } from './app.js';
import type { StartPractice } from './practice.js';

const HAN = /[\u4e00-\u9fff]/;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const plain = (text: string | null | undefined) => (text ?? '').replace(/\u00a0/g, ' ');

let root: HTMLElement;
const guide = () => plain(root.querySelector('.guide')?.textContent);
const again = () => root.querySelector<HTMLButtonElement>('.guide-row button')!;
const stage = () => root.querySelector<HTMLElement>('.stage')!;

type On = Parameters<StartPractice>[1];

/** The practice as the page sees it: `on` is what the layer would call. */
async function open(over: Partial<WelcomeDeps> = {}) {
  let on: On | undefined;
  const startPractice = vi.fn<StartPractice>(async (_image, handlers) => void (on = handlers));
  renderWelcome({
    root,
    sample: { url: 'practice.png', w: 1600, h: 1000 },
    startPractice,
    isPinned: async () => true,
    shortcut: async () => 'Alt+Shift+P',
    menuLanguage: over.language ?? 'auto',
    ...over,
  });
  await settle();
  const annotate = (count: number) =>
    on!.change({ items: Array.from({ length: count }) } as AnnotationSession);
  return { startPractice, annotate, close: (reason: 'sent' | 'dismissed') => on!.close(reason) };
}

beforeEach(() => {
  root = document.createElement('main');
  document.body.replaceChildren(root);
  // happy-dom loads no pictures.
  Object.assign(HTMLImageElement.prototype, { decode: async () => undefined });
});
afterEach(() => vi.unstubAllGlobals());

describe.each([
  {
    language: 'en',
    locale: 'en',
    title: 'Get started with pinmark',
    start: 'Click something that looks wrong in the picture, write one line, and press Enter.',
    marked: /^Marked\. Click “Copy for AI”, .* then copy the text and the image\.$/,
    sent: /^Practice done\. Paste into a chat with an AI .* downloads folder\.$/,
    closed: 'Practice closed. Open any web page to start annotating.',
    again: 'Try again',
    menu: 'Or right-click the page and choose “Annotate the visible area with pinmark”',
  },
  {
    language: 'zh',
    locale: 'zh-CN',
    title: '开始使用 pinmark',
    start: '点一下图里不对劲的地方，写一句话，按回车。',
    marked: /^标好了。点「复制给 AI」，.*再把文字和图片都复制出去。$/,
    sent: /^练习完成。到 ChatGPT、Claude 等 AI 的对话框里粘贴：.*下载文件夹里。$/,
    closed: '练习已关闭。打开任意网页就能开始标注。',
    again: '再试一次',
    menu: '或者右键网页，选「用 pinmark 标注当前屏」',
  },
] as const)('in $language', ({ language, locale, title, ...said }) => {
  const isEnglish = language === 'en';
  const inLanguage = (text: string | null | undefined) =>
    isEnglish ? expect(text).not.toMatch(HAN) : expect(text).toMatch(HAN);

  it('leads through the practice, with a layer that speaks the same', async () => {
    const { startPractice, annotate, close } = await open({ language });
    expect([document.documentElement.lang, document.title]).toEqual([locale, title]);
    expect(startPractice.mock.calls[0]![2]).toBe(language);
    expect([stage().dataset.state, guide(), again().hidden]).toEqual(['ready', said.start, true]);
    inLanguage(stage().querySelector('img')!.alt);

    annotate(1);
    expect(guide()).toMatch(said.marked);
    // The name on the button of the layer, which is where the user has to find it.
    expect(guide()).toContain(layerStringsFor(language).delivery.clipboard.action);
    annotate(0);
    expect(guide()).toBe(said.start);

    close('sent');
    expect([stage().dataset.state, again().hidden]).toEqual(['done', false]);
    expect(guide()).toMatch(said.sent);
    expect(again().textContent).toBe(said.again);
  });

  it('does not call it done when the layer was closed with the image still to copy', async () => {
    const { startPractice, annotate, close } = await open({ language });
    annotate(1);
    // Text copied and "Done": the layer stays, and closing it then is no delivery.
    close('dismissed');
    expect(guide()).toBe(said.closed);
    expect(startPractice).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), language);
    again().click();
    await settle();
    expect([stage().dataset.state, guide()]).toEqual(['ready', said.start]);
  });

  it('says that it is preparing, and when that failed', async () => {
    let fail = (_: Error) => {};
    const startPractice = () => new Promise<void>((_resolve, reject) => (fail = reject));
    await open({ language, startPractice });
    expect(document.documentElement.lang).toBe(locale);
    expect([stage().dataset.state, again().hidden]).toEqual(['loading', true]);
    inLanguage(guide());
    const loading = guide();
    fail(new Error('broken'));
    await settle();
    expect([stage().dataset.state, again().hidden]).toEqual(['error', false]);
    inLanguage(guide());
    expect(guide()).not.toBe(loading);
  });

  it('lists the ways to start, also without a shortcut and without the pinned icon', async () => {
    await open({ language });
    expect(document.title).toBe(title);
    const steps = () => [...root.querySelectorAll('.steps li')].map((li) => li.textContent);
    expect(steps()[1]).toBe(isEnglish ? 'Press Alt+Shift+P' : '按 Alt+Shift+P');
    expect(steps()[2]).toBe(said.menu);
    expect(root.querySelector<HTMLElement>('.pin')!.hidden).toBe(true);
    if (isEnglish) expect(root.textContent).not.toMatch(HAN);

    await open({ language, shortcut: async () => '', isPinned: async () => false });
    expect(steps()[1]).toBe(
      isEnglish
        ? 'No shortcut is assigned yet. You can set one at chrome://extensions/shortcuts'
        : '快捷键还没有分配，可以在 chrome://extensions/shortcuts 里设置',
    );
    const pin = root.querySelector<HTMLElement>('.pin')!;
    expect(pin.hidden).toBe(false);
    inLanguage(pin.textContent);
    if (isEnglish) expect(root.textContent).not.toMatch(HAN);
  });
});

it.each([
  ['zh-CN', 'zh'],
  ['de', 'en'],
])('goes by the browser when nothing else is said (%s)', async (browser, language) => {
  vi.stubGlobal('navigator', { language: browser });
  const { startPractice } = await open();
  expect(startPractice.mock.calls[0]![2]).toBe(language);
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
  await open({ menuLanguage: manifestLanguage(fake.chrome) });
  expect(document.documentElement.lang).toBe(browser.locale);
  const step = root.querySelectorAll('.steps li')[2]!.textContent;
  expect(step).toBe(
    browser.locale === 'en' ? `Or right-click the page and choose “${menu}”` : `或者右键网页，选「${menu}」`,
  );
});
