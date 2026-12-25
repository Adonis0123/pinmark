// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { fakeChrome } from '../../test/fake-chrome.js';
import { interfaceLanguage } from '../strings.js';
import { renderBlocked } from './app.js';

const HAN = /[\u4e00-\u9fff]/;

it.each([
  ['en', 'en', 'This page cannot be annotated', 'Try it on a sample picture first'],
  ['zh', 'zh-CN', '这个页面不能标注', '先用示例图练习'],
] as const)('explains in %s what to do instead', (language, locale, title, practice) => {
  const root = document.createElement('main');
  document.body.replaceChildren(root);
  renderBlocked({ root, language, interfaceLanguage: language });
  expect([document.documentElement.lang, document.title]).toEqual([locale, title]);
  expect(root.querySelector('h1')?.textContent).toBe(title);
  const texts = [...root.querySelectorAll('p')].map((p) => p.textContent ?? '');
  expect(texts).toHaveLength(3);
  for (const text of texts) {
    if (language === 'en') expect(text).not.toMatch(HAN);
    else expect(text).toMatch(HAN);
  }
  const link = root.querySelector('a')!;
  expect([link.getAttribute('href'), link.target, link.textContent]).toEqual([
    '/welcome.html',
    '_blank',
    practice,
  ]);
});

afterEach(() => vi.unstubAllGlobals());

// `interface`: named as a folder of `_locales` would be. `pages`: what `navigator` names first.
it.each([
  { interface: 'en', pages: 'zh-CN', hint: /先在扩展详情页打开「Allow access to file URLs」/ },
  { interface: 'zh_CN', pages: 'en-US', hint: /first turn on “允许访问文件网址” on the details page/ },
  // The manifest is in English there, the browser is not.
  { interface: 'zh_TW', pages: 'en-US', hint: /first turn on “允许访问文件网址” on the details page/ },
  { interface: 'zh_TW', pages: 'zh-TW', hint: /先在扩展详情页打开「允许访问文件网址」/ },
])('quotes the switch of the browser in the language of its interface ($interface) on a page in $pages', (browser) => {
  const fake = fakeChrome();
  fake.state.locale = browser.interface;
  vi.stubGlobal('navigator', { language: browser.pages });
  const root = document.createElement('main');
  document.body.replaceChildren(root);
  renderBlocked({ root, interfaceLanguage: interfaceLanguage(fake.chrome) });
  expect(root.querySelector('.hint')?.textContent).toMatch(browser.hint);
});
