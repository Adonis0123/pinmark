import type { ConfigField, PluginMeta, SkippedPlugin } from '@ua/plugins-builtin';
import type { Language, LanguageOption, Strings as LayerStrings } from '@ua/ui';
import type { NoticeCode } from './messaging/messages.js';

/** The name of a button inside a sentence, kept on one line where the sentence wraps. */
const named = (label: string): string => label.replace(/ /g, '\u00a0');

/** The words of a field on the settings page. What is left out stays as the catalog has it. */
type FieldWords = Partial<Pick<ConfigField, 'title' | 'description'>> & {
  enumTitles?: readonly string[];
};
type PluginWords = { label: string; description: string };

/**
 * The catalog names in English only its outputs. Everything else that the settings page shows of
 * it is said here, by plugin id and field name.
 */
const CATALOG_EN: Readonly<
  Record<string, Partial<PluginWords> & { fields?: Readonly<Record<string, FieldWords>> }>
> = {
  'dom-hybrid-enricher': {
    label: 'Page element details',
    description:
      'Records the page element under each annotation (selector, visible text, styles), so the AI can find the place.',
    fields: {
      sourceLocation: {
        title: 'Source location in development builds',
        description:
          'When the page is a development build, adds the component name and the relative path of its source file.',
      },
    },
  },
  'env-context': {
    label: 'Browser and environment details',
    description:
      'Adds browser, system, language, time zone, window and screen size, and the page address and title with sensitive parts removed.',
  },
  'indexeddb-history': {
    label: 'History on this device',
    description:
      'Keeps annotations and screenshots in this browser: 20 at most, deleted after 24 hours.',
  },
  'ai-clipboard-som': {
    fields: {
      action: {
        title: 'Default action',
        description: 'Used when nothing on screen picks an action.',
        enumTitles: [
          'Copy the text first, then the numbered image',
          'Copy the numbered image (PNG) first, then the text',
          'Download the PNG and copy the text with its file name',
        ],
      },
    },
  },
  'screenshot-export': {
    fields: {
      action: {
        title: 'Default action',
        description: 'Used when nothing on screen picks an action.',
        enumTitles: ['Copy PNG', 'Download PNG'],
      },
    },
  },
  'webhook-multipart': {
    fields: {
      url: {
        title: 'Webhook address',
        description:
          'The receiver must allow cross-origin requests (CORS). Otherwise the browser cannot read the result and reports a failure.',
      },
      includeCleanImage: {
        title: 'Attach the image without numbers',
        description: 'With blacked-out areas, the blacked-out image is attached.',
      },
      includeCrops: { title: 'Attach a detail image of each annotation' },
      timeoutSeconds: { title: 'Timeout (seconds)' },
    },
  },
};

const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;

// Said in more than one place, and each place has to say the same.
const ADVANCED_EN = 'Advanced';
const ADVANCED_ZH = '高级';

/** Everything the extension says outside the annotation layer, one section for each place. */
export const EN = {
  language: 'en' as Language,
  /** For the `lang` attribute: screen readers and fonts go by it. */
  locale: 'en',
  /**
   * What the browser shows before any script runs: in the list of extensions and in the list of
   * shortcuts. It reads them from `public/_locales`, which has to say the same.
   */
  manifest: {
    description:
      'Drop pins, draw boxes and write notes on a screenshot of a web page, then hand the picture and the text to an AI or file a bug.',
    command: 'Annotate the visible area',
  },
  /** The toolbar icon and the menu of the page. */
  action: {
    /** In `public/_locales` as well: the manifest names the icon until a tab gets another title. */
    title: 'Annotate with pinmark (visible area only)',
    menu: 'Annotate the visible area with pinmark',
    failed: 'The screenshot did not work. Try again.',
    refused: 'This page cannot be annotated. Switch to a regular web page and try again.',
  },
  /** What the browser calls its own things, on the details page of an extension. */
  browser: { fileAccess: 'Allow access to file URLs' },
  /** Shown on top of the page that was to be annotated. */
  notices: {
    'pinch-zoom': 'The page is pinch-zoomed. Zoom back out to normal size, then annotate.',
    'page-changed':
      'The page changed or reloaded during the screenshot, so the picture was dropped. Try again.',
    'scan-failed':
      'The page could not be checked for sensitive fields, so the screenshot was cancelled to be safe.',
    'capture-failed': 'The screenshot failed. Try again.',
    'canvas-failed': 'The annotator did not load. Try again.',
    'dialog-closed': 'The dialog on the page was closed, so the annotator closed with it.',
  } satisfies Record<NoticeCode, string>,
  /** Around the layer, in the frame of the extension. */
  canvas: {
    loading: 'Loading screenshot…',
    close: 'Close',
    notFound: 'The screenshot was not found. Start again from the toolbar icon.',
    taken:
      'This screenshot was opened already or has expired. The annotator closes by itself. Start again.',
    failed: 'The screenshot could not be loaded. Close and try again.',
    scope: 'Visible area only',
    skipped: {
      reserved: 'not available yet',
      'missing-port': 'not available in this version',
      'invalid-config': 'settings incomplete, check the extension options',
    } satisfies Record<SkippedPlugin['reason'], string>,
    /** `id`: of a plugin. */
    problem: (id: string, reason: string) => `${id}: ${reason}`,
    startFailed: (id: string | undefined) => `${id ?? 'A plugin'}: could not start`,
    /** Between `scope` and each problem. */
    join: '; ',
  },
  /** The popup on a page that no script may be injected into. */
  blocked: {
    title: 'This page cannot be annotated',
    why: 'New tabs, browser settings, the extension store and the pages of pinmark itself cannot be captured.',
    next: 'Open a regular web page and click the pinmark icon again.',
    /** `label`: `browser.fileAccess` in the language of the browser's interface. */
    files: (label: string) =>
      `To annotate a file on this computer, first turn on “${label}” on the details page of the extension.`,
    practice: 'Try it on a sample picture first',
  },
  welcome: {
    title: 'Get started with pinmark',
    heading:
      'Point at a problem on a screenshot of a web page, write one line, and hand it to an AI to fix.',
    practice: {
      loading: 'Preparing the sample picture…',
      sample: 'Sample web page to try it on: the product page of a canvas bag',
      start: 'Click something that looks wrong in the picture, write one line, and press Enter.',
      /** Both halves: the practice is through only when the image has left as well. */
      marked: (layer: LayerStrings) =>
        `Marked. Click “${named(layer.delivery.clipboard.action)}”, check what it shows, then copy the text and the image.`,
      sent: 'Practice done. Paste into a chat with an AI such as ChatGPT or Claude: the clipboard holds what you copied last, and a downloaded image is in your downloads folder.',
      closed: 'Practice closed. Open any web page to start annotating.',
      failed:
        'The practice could not be set up. Everything else works: open any web page to start annotating.',
      again: 'Try again',
    },
    steps: {
      heading: 'Start on any web page',
      icon: 'Open a web page and click the pinmark icon in the toolbar',
      /** Around the keys. */
      shortcut: ['Press ', ''] as [before: string, after: string],
      /** Around the address of the browser page that assigns shortcuts. */
      noShortcut: ['No shortcut is assigned yet. You can set one at ', ''] as [
        before: string,
        after: string,
      ],
      /**
       * `name`: `action.menu` in the language of the manifest, which the service worker made the
       * menu in. A page may speak another one.
       */
      menu: (name: string) => `Or right-click the page and choose “${name}”`,
      /** In bold, before `pinHow`. */
      pinFirst: 'Pin the icon first: ',
      pinHow:
        'click the puzzle button at the top right of the browser, then the pin next to pinmark.',
      limits:
        'Only the part of the page that the window shows is captured. New tabs, browser settings and the extension store cannot be annotated. On this page you can only try it on the picture.',
    },
  },
  options: {
    title: 'pinmark settings',
    intro: {
      heading: 'How to start',
      /** `name`: as for `welcome.steps.menu`. */
      how: (name: string) =>
        `On a web page, click the toolbar icon, press the shortcut (Alt+Shift+P by default), or choose “${name}” from the right-click menu.`,
      scope:
        'Visible area only: the screenshot covers what the window shows right now. Long pages are not scrolled and stitched together.',
      practice: 'Try it on a sample picture',
    },
    loading: 'Loading settings…',
    loadFailed: 'The settings could not be loaded. Nothing was changed.',
    reload: 'Load again',
    empty: 'There is nothing to set up.',
    status: {
      saving: 'Saving…',
      failed: 'Saving failed. The previous settings still apply.',
      retry: 'Save again',
      typing: 'Not saved yet. It is saved when you press Enter or leave the field.',
      partly: 'Not everything was saved. See the field marked in red.',
      saved: 'Saved. It applies the next time you annotate.',
    },
    after: 'After annotating',
    advanced: ADVANCED_EN,
    send: {
      title: 'Default output',
      needsAddress: 'enter the address first',
      needsAdvanced: `fix the settings under “${ADVANCED_EN}” first`,
      /** An output that cannot be chosen right now. `reason`: one of the two above. */
      unavailable: (label: string, reason: string) => `${label} (${reason})`,
      changed: (label: string) =>
        `The settings of “${label}” just changed on another page and are not what you saw when you chose it. The new ones apply now, so check them.`,
      refused: (label: string) =>
        `Not changed to “${label}”: its settings just changed on another page. Look at the new settings, then choose again.`,
      none: 'No output is available right now. Choose one.',
      toWebhook: (layer: LayerStrings) =>
        `The toolbar button becomes “${named(layer.delivery.send.action)}”. After you confirm, it goes straight to the address below.`,
      toChat: 'After copying, you paste it into your AI chat.',
      /** `description`: what the catalog says about the output. `effect`: one of the two above. */
      hint: (description: string, effect: string) =>
        `${description} ${effect} You can preview it and switch before you confirm.`,
    },
    webhook: {
      /** `description`: what the catalog says about the address, or nothing. */
      hint: (description: string) =>
        `Optional. With an address, annotations and screenshots can go to your ticket system or automation. ${description}`.trim(),
      /** `problem`: see `catalog.problem`. */
      refused: (problem: string) => `${problem}. Sending to a webhook works only once this is right.`,
    },
    notSaved: (problem: string) => `${problem}. This setting is not saved yet.`,
  },
  /** What the settings page shows of the plugin catalog. */
  catalog: {
    plugin: (meta: PluginMeta): PluginWords => {
      const said = own(CATALOG_EN, meta.id);
      return {
        label: meta.labels?.en ?? said?.label ?? meta.label,
        description: meta.descriptions?.en ?? said?.description ?? meta.description,
      };
    },
    field: (pluginId: string, name: string): FieldWords =>
      own(own(CATALOG_EN, pluginId)?.fields, name) ?? {},
    /**
     * Why a value was refused, without a full stop. The catalog decides that it is wrong and says
     * so in Chinese (`said`), so the same checks are gone through here, in its order.
     */
    problem: (field: ConfigField, value: unknown, said: string): string => {
      if (field.type === 'boolean') return 'Must be on or off';
      if (field.type === 'integer') {
        return `Enter a whole number from ${field.minimum} to ${field.maximum}`;
      }
      if (typeof value !== 'string') return 'Must be text';
      if ('enum' in field) return 'Choose one from the list';
      if (value.trim().length > field.maxLength) {
        return `No more than ${field.maxLength} characters`;
      }
      return field.format === 'web-url'
        ? 'Enter a full address that starts with http:// or https://, without a user name or password'
        : said;
    },
  },
};

export type Strings = typeof EN;
export type { Language, LanguageOption };

export const ZH: Strings = {
  language: 'zh',
  locale: 'zh-CN',
  manifest: {
    description: '在网页截图上落点、画框、写批注，再把图和文字交给 AI 或提 Bug。',
    command: '标注当前屏',
  },
  action: {
    title: '用 pinmark 标注（仅当前屏）',
    menu: '用 pinmark 标注当前屏',
    failed: '这次截屏没有成功，请再试一次',
    refused: '这个页面不能标注，请换到普通网页再试',
  },
  browser: { fileAccess: '允许访问文件网址' },
  notices: {
    'pinch-zoom': '页面正处于双指放大状态，请先缩回原始大小再标注。',
    'page-changed': '截屏时页面发生了切换或刷新，这张图已丢弃，请重试。',
    'scan-failed': '无法确认页面上的敏感内容，为避免泄露已取消截屏。',
    'capture-failed': '截屏失败，请重试。',
    'canvas-failed': '标注画布没有加载出来，请重试。',
    'dialog-closed': '页面弹窗已关闭，标注随之结束。',
  },
  canvas: {
    loading: '正在读取截图…',
    close: '关闭',
    notFound: '没有找到对应的截图，请从工具栏图标重新开始。',
    taken: '这张截图已经被领取或已过期。画布会自动关闭，请重新开始。',
    failed: '截图没有读取成功，请关闭后重试。',
    scope: '仅当前屏',
    skipped: {
      reserved: '尚未实现',
      'missing-port': '当前版本不可用',
      'invalid-config': '设置不完整，请到扩展选项页检查',
    },
    problem: (id, reason) => `${id}：${reason}`,
    startFailed: (id) => `${id ?? '插件'}：启动失败`,
    join: '；',
  },
  blocked: {
    title: '这个页面不能标注',
    why: '新标签页、浏览器设置、应用商店和 pinmark 自己的页面都不能截图标注。',
    next: '打开一个普通网页，再点一次 pinmark 图标。',
    files: (label) => `要标注电脑上的本地文件，先在扩展详情页打开「${label}」。`,
    practice: '先用示例图练习',
  },
  welcome: {
    title: '开始使用 pinmark',
    heading: '在网页截图上指出问题，写一句话，交给 AI 去改。',
    practice: {
      loading: '正在准备练习用的图…',
      sample: '练习用的示例网页：一个帆布包的商品页',
      start: '点一下图里不对劲的地方，写一句话，按回车。',
      marked: (layer) =>
        `标好了。点「${named(layer.delivery.clipboard.action)}」，看清内容，再把文字和图片都复制出去。`,
      sent: '练习完成。到 ChatGPT、Claude 等 AI 的对话框里粘贴：剪贴板里是你最后复制的那一样，下载的图片在下载文件夹里。',
      closed: '练习已关闭。打开任意网页就能开始标注。',
      failed: '练习没有准备好，不影响使用：打开任意网页就能开始标注。',
      again: '再试一次',
    },
    steps: {
      heading: '在任意网页上开始',
      icon: '打开一个网页，点工具栏里的 pinmark 图标',
      shortcut: ['按 ', ''],
      noShortcut: ['快捷键还没有分配，可以在 ', ' 里设置'],
      menu: (name) => `或者右键网页，选「${name}」`,
      pinFirst: '先把图标固定住：',
      pinHow: '点浏览器右上角的拼图按钮，再点 pinmark 旁边的图钉。',
      limits:
        '只截取窗口里正在显示的部分。新标签页、浏览器设置和应用商店不能标注，这一页只能在图上练习。',
    },
  },
  options: {
    title: 'pinmark 设置',
    intro: {
      heading: '怎么开始',
      how: (name) =>
        `在网页上点击工具栏图标、按快捷键（默认 Alt+Shift+P），或在右键菜单里选「${name}」。`,
      scope: '仅当前屏：只截取窗口里正在显示的部分，不会滚动拼接长页面。',
      practice: '用示例图练习一次',
    },
    loading: '正在读取设置…',
    loadFailed: '设置读取失败，你的配置没有被改动。',
    reload: '重新读取',
    empty: '没有可以设置的内容。',
    status: {
      saving: '正在保存…',
      failed: '保存失败，现在用的还是原来的设置。',
      retry: '重新保存',
      typing: '还没有保存，按回车或离开输入框后保存。',
      partly: '没有全部保存，请看标红的那一项。',
      saved: '已保存，下次标注时生效。',
    },
    after: '标注好以后',
    advanced: ADVANCED_ZH,
    send: {
      title: '默认输出方式',
      needsAddress: '先填好网址',
      needsAdvanced: `先改好「${ADVANCED_ZH}」里的设置`,
      unavailable: (label, reason) => `${label}（${reason}）`,
      changed: (label) =>
        `「${label}」的设置刚在别的页面变了，和你选的时候不一样。现在用的是新的设置，请核对。`,
      refused: (label) =>
        `没有改成「${label}」：它的设置刚在别的页面变了。请看过新的设置，再选一次。`,
      none: '现在没有可用的输出方式，请选一个。',
      toWebhook: (layer) =>
        `工具条上的按钮变成「${named(layer.delivery.send.action)}」，确认后直接发到下面的网址。`,
      toChat: '复制后由你粘贴到 AI 的对话框里。',
      hint: (description, effect) => `${description}${effect}确认前可以预览和更换。`,
    },
    webhook: {
      hint: (description) => `选填。填了就能把标注和截图发到你的工单或自动化。${description}`,
      refused: (problem) => `${problem}。填对之后才能发送到 Webhook。`,
    },
    notSaved: (problem) => `${problem}。这一项还没有保存。`,
  },
  catalog: {
    plugin: (meta) => ({
      label: meta.labels?.zh ?? meta.label,
      description: meta.descriptions?.zh ?? meta.description,
    }),
    field: () => ({}),
    problem: (_field, _value, said) => said,
  },
};

/**
 * `auto` goes by the browser, the way the layer does: Chinese for every Chinese locale, English
 * for the rest.
 */
export const stringsFor = (language: LanguageOption = 'auto'): Strings =>
  /^zh\b/i.test(language === 'auto' ? navigator.language : language) ? ZH : EN;

/**
 * The language of the `_locales` folder that the browser took for the manifest. It goes by the
 * language of its own interface, which need not be the one that `navigator` names first. The icon
 * must not change its language with the first click, and a page has to call the menu what the
 * browser calls it.
 */
export function manifestLanguage({ i18n }: Pick<typeof chrome, 'i18n'>): LanguageOption {
  const said = i18n.getMessage('language');
  return said === 'en' || said === 'zh' ? said : 'auto';
}

/**
 * What the browser's interface speaks, for the names of its own things. Not `manifestLanguage`:
 * where `_locales` has no folder the manifest is in English, and the browser still is not.
 */
export const interfaceLanguage = ({ i18n }: Pick<typeof chrome, 'i18n'>): Language =>
  /^zh\b/i.test(i18n.getUILanguage()) ? 'zh' : 'en';
