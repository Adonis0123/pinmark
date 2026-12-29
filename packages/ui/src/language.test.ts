import type { AnnotationFrame, ImageCompositor, OutputPlugin, PluginHost } from '@ua/core';
import { createPluginHost } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnnotatorHandle, MountAnnotatorOptions } from './index.js';
import { mountAnnotator, mountAnnotatorStatus, stringsFor } from './index.js';

/** Names of products, formats and keys. They read the same in Chinese. */
const NAMES = [
  'AI',
  'Markdown',
  'PNG',
  'JPEG',
  'WebP',
  'GIF',
  'MB',
  'Ctrl',
  'Enter',
  'Esc',
  'V',
  'JSON',
  'DOM',
  'ARIA',
  'ID',
];
const USER_TEXT = '把沙发换成绿色';

/** Latin words that are left in a text once the names are gone. */
const english = (text: string): string[] =>
  (text.match(/[A-Za-z]+/g) ?? []).filter((word) => !NAMES.includes(word));

/** All that can be seen or read out, but for the payload, which is data. */
function interfaceTexts(root: ShadowRoot): string[] {
  const texts: string[] = [];
  const visit = (node: Node): void => {
    if (node instanceof Text) texts.push(node.data);
    if (node instanceof Element) {
      if (node.matches('style, .payload pre')) return;
      for (const name of ['aria-label', 'title', 'alt', 'placeholder', 'data-longest']) {
        const value = node.getAttribute(name);
        if (value !== null) texts.push(value);
      }
    }
    node.childNodes.forEach(visit);
  };
  visit(root);
  return texts.map((text) => text.trim()).filter((text) => text !== '');
}

const png = () => new Blob(['png'], { type: 'image/png' });
const frame = (): AnnotationFrame => ({
  id: 'frame-1',
  surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600 },
  asset: { kind: 'blob', blob: png(), mime: 'image/png', source: 'original-media' },
  redactionMasks: [],
  uninspectableRects: [{ x: 0, y: 0, w: 10, h: 10 }],
});
const compositor: ImageCompositor = {
  redact: async () => png(),
  annotate: async () => png(),
  crop: async () => png(),
};
const deliver = vi.fn(async () => undefined);
const som: OutputPlugin = {
  id: 'ai-clipboard-som',
  kind: 'output',
  label: 'Fallback',
  labels: { en: 'Numbered image', zh: '标号图和文字' },
  supports: ['sdk'],
  format: async (session, _o, { text, images }) => ({
    kind: 'bundle',
    text: text.formatAnnotatedMarkdown(session),
    annotatedPng: await images.annotated(),
  }),
  outgoing: (payload) => (payload.kind === 'bundle' ? { kind: 'text', text: payload.text } : payload),
  delivery: () => 'clipboard',
  deliver,
};
const shot: OutputPlugin = {
  id: 'screenshot-export',
  kind: 'output',
  label: '截图',
  supports: ['sdk'],
  format: async (_s, _o, { images }) => ({
    kind: 'image',
    image: { kind: 'blob', blob: await images.crop({ x: 0, y: 0, w: 100, h: 100 }), mime: 'image/png', source: 'original-media' },
    filename: '1.2',
  }),
  delivery: () => 'clipboard',
  deliver,
};

let handle: AnnotatorHandle | null = null;
let host: PluginHost;
async function mount(options: Partial<MountAnnotatorOptions> = {}): Promise<ShadowRoot> {
  host = createPluginHost({ host: 'sdk', plugins: [som, shot], compositor });
  await host.setup();
  handle = mountAnnotator(document.body, {
    host: 'sdk',
    frame: frame(),
    pluginHost: host,
    outputs: { send: som.id },
    ...options,
  });
  const root = document.querySelector('pinmark-annotator')!.shadowRoot!;
  root.querySelector('.media img')!.dispatchEvent(new Event('load'));
  return root;
}

const text = (root: ShadowRoot, selector: string) =>
  root.querySelector<HTMLElement>(selector)?.textContent ?? null;
const byText = (root: ShadowRoot, label: string) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent === label && !b.hidden)!;
const byLabel = (root: ShadowRoot, label: string) =>
  root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
function drag(root: ShadowRoot, from: number, to: number): void {
  const at = (type: string, clientX: number) =>
    root.querySelector('.surface')!.dispatchEvent(
      new PointerEvent(type, { clientX, clientY: clientX, button: 0, isPrimary: true, pointerId: 1, bubbles: true }),
    );
  at('pointerdown', from);
  if (to !== from) at('pointermove', to);
  at('pointerup', to);
}
const key = (target: EventTarget, name: string) =>
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, composed: true, cancelable: true }),
  );
function write(root: ShadowRoot): HTMLTextAreaElement {
  drag(root, 300, 300);
  const input = root.querySelector<HTMLTextAreaElement>('.composer:not([inert]) textarea')!;
  input.value = USER_TEXT;
  input.dispatchEvent(new Event('input'));
  return input;
}
const setBrowser = (language: string) =>
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);

beforeEach(() => {
  deliver.mockReset().mockImplementation(async () => undefined);
  vi.stubGlobal(
    'ClipboardItem',
    class {
      constructor(readonly data: Record<string, Promise<Blob>>) {}
    },
  );
  const clipboard = { write: async ([item]: Array<{ data: Record<string, Promise<Blob>> }>) => void (await Promise.all(Object.values(item!.data))) };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
});
afterEach(async () => {
  void handle?.destroy();
  handle = null;
  await host?.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('the language of a layer', () => {
  it.each([
    ['zh-CN', undefined, '导出', 'zh-CN'],
    ['zh-TW', 'auto', '导出', 'zh-CN'],
    ['de-DE', 'auto', 'Export', 'en'],
    ['zh-CN', 'en', 'Export', 'en'],
    ['en-US', 'zh', '导出', 'zh-CN'],
  ] as const)('browser %s, option %s', async (browser, language, label, lang) => {
    setBrowser(browser);
    const root = await mount(language === undefined ? {} : { language });
    expect(byLabel(root, label)).not.toBeNull();
    expect(root.querySelector<HTMLElement>('.ui')!.lang).toBe(lang);
  });

  it('stays as it was when the layer opened', async () => {
    const root = await mount({ language: 'auto' });
    // Shows as well that the search below can find something.
    expect(interfaceTexts(root).flatMap(english)).toContain('annotate');
    setBrowser('zh-CN');
    key(write(root), 'Enter');
    byLabel(root, 'Export').click();
    expect(byText(root, 'Copy text')).toBeDefined();
  });

  it('goes for the view that stands in for the layer too', () => {
    const status = mountAnnotatorStatus(document.body, { language: 'zh', onCancel() {}, onRetry() {} });
    const root = document.querySelector('pinmark-annotator')!.shadowRoot!;
    expect(text(root, '.hint')).toBe('正在加载图片…');
    status.fail(stringsFor('zh').opening.failed);
    expect(interfaceTexts(root).flatMap(english)).toEqual([]);
    expect(byText(root, '重试')).toBeDefined();
    status.destroy();
  });
});

describe('a Chinese layer', () => {
  it('has no English left in any of its main states', async () => {
    const root = await mount({ language: 'zh', confirmClose: true });
    const check = (state: string) => {
      const texts = interfaceTexts(root);
      expect(texts.filter((words) => english(words).length > 0), state).toEqual([]);
    };
    const isReady = () => root.querySelector<HTMLButtonElement>('.preview footer .primary')!.disabled === false;

    expect(text(root, '.hint')).toBe('点击或拖动来标注');
    check('toolbar');
    key(write(root), 'Escape');
    expect(text(root, '.notice p')).toBe('已放弃这条备注');
    check('notice');
    const input = write(root);
    check('note');
    key(input, 'Enter');
    expect(text(root, '.hint')).toBe('1 条标注，点击继续添加');
    byLabel(root, '涂黑区域').click();
    drag(root, 400, 500);
    check('blacked out area');
    byLabel(root, '标注').click();
    byLabel(root, '导出').click();
    check('menu');
    byText(root, '框选区域…').click();
    drag(root, 400, 500);
    check('selected area');
    byText(root, '复制').click();
    await vi.waitFor(() => expect(text(root, '.notice p')).toBe('图片已复制'));
    check('export');

    byText(root, '复制给 AI').click();
    await vi.waitFor(() => expect(isReady()).toBe(true));
    expect(text(root, '.preview h2')).toBe('复制前请核对');
    expect(text(root, '.preview footer .primary')).toBe('复制');
    expect([...root.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['标号图和文字', '截图']);
    check('preview');
    deliver.mockRejectedValueOnce(new Error('503'));
    byText(root, '复制').click();
    await vi.waitFor(() =>
      expect(text(root, '.problem')).toBe('复制失败（503）。标注都还在，请重试。'),
    );
    check('error');
    byText(root, '返回').click();

    byLabel(root, '关闭标注工具').click();
    expect(text(root, '.hint')).toBe('关闭后标注就没有了，确定关闭吗？');
    check('confirm');
    byText(root, '继续标注').click();

    byText(root, '复制给 AI').click();
    await vi.waitFor(() => expect(isReady()).toBe(true));
    byText(root, '复制').click();
    await vi.waitFor(() => expect(root.querySelector('.handoff')).not.toBeNull());
    expect(text(root, '.preview h2')).toBe('已复制，请粘贴到 AI 对话里。');
    expect(text(root, '#preview-lead')).toContain('接下来复制标号图');
    check('hand-off');
  });
});

/** Every text of a table by its path. Functions are called with something for each parameter. */
function leaves(value: unknown, path: string, ...given: unknown[]): Array<[string, string]> {
  if (typeof value === 'string') return [[path, value]];
  if (typeof value === 'function') return leaves(value(...given), path);
  return Object.entries(value as object).flatMap(([name, part]) => {
    const at = `${path}.${name}`;
    const takesLists = at.endsWith('images.files') || at.endsWith('handoff.files');
    const numbers = at.endsWith('missing.someReferences') ? [1, 3, [1, 2]] : [[1, 2]];
    const args = at.includes('missing.some') ? numbers : takesLists ? [['1', '2'], 2] : [2, 2, 2];
    // Phrases that take another text get it as a number: no language is in it.
    const texts = /lost|imageLeftOut|imageInMenu|images\.open/.test(at) ? ['2', '2', '2'] : args;
    return leaves(part, at, ...texts);
  });
}

describe('the table', () => {
  it('has Chinese for everything, down to the messages that few people see', () => {
    const table = stringsFor('zh');
    const all = leaves({ ...table, language: '', locale: '' }, 'zh');
    expect(all.length).toBeGreaterThan(180);
    expect(all.filter(([, words]) => english(words).length > 0)).toEqual([]);
  });

  it('uses full-width punctuation between Chinese characters', () => {
    const all = leaves(stringsFor('zh'), 'zh');
    expect(all.filter(([, words]) => /[\u4e00-\u9fff][,.:;?!()]/.test(words))).toEqual([]);
  });

  it('keeps en and zh keys in 1:1 parity across Wave 2 and Wave 3 strings', () => {
    const en = stringsFor('en');
    const zh = stringsFor('zh');
    const enPaths = leaves({ ...en, language: '', locale: '' }, 't').map(([path]) => path);
    const zhPaths = leaves({ ...zh, language: '', locale: '' }, 't').map(([path]) => path);
    expect(zhPaths).toEqual(enPaths);

    expect(en.retake.captureNow).toBe('Capture now');
    expect(en.retake.delay5s).toBe('5s delay');
    expect(en.retake.pressSpace).toBe('Press Space to capture');
    expect(en.inspector.title).toBe('Dev info');
    expect(en.inspector.empty).toBe('No details captured');
    expect(en.menu.copyJson).toBe('Copy JSON');
    expect(en.menu.downloadJson).toBe('Download JSON');
    expect(en.notices.jsonCopied).toBe('JSON copied');
    expect(en.notices.jsonDownloaded).toBe('JSON downloaded');
    expect(zh.retake.countdown(5)).toBe('5 秒');
    expect(en.retake.countdown(5)).toBe('5s');
  });
});
