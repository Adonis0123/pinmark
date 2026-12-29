import type { OutputDelivery } from '@ua/core';
import { keyLabel } from './keys.js';

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** The layer speaks one of these from the moment it is mounted. */
export type Language = 'en' | 'zh';

const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/** The name of a button inside a sentence, kept on one line where the sentence wraps. */
const named = (label: string): string => label.replace(/ /g, '\u00a0');

/**
 * All that the layer says about one way of delivering. Whole sentences, because the languages do
 * not build them from the same parts.
 */
const deliveryEn = (
  own: {
    /** The toolbar button. */
    action: string;
    /** The button that delivers. */
    confirm: string;
    /** Shown once it worked. */
    done: string;
    /** What the preview promises. */
    promise: string;
  },
  { verb, doing, past }: { verb: string; doing: string; past: string },
) => ({
  ...own,
  title: `Check before ${doing}`,
  tooltip: `Check and ${verb}`,
  as: `${capital(verb)} as`,
  busy: `${capital(doing)}…`,
  slow: `Still ${doing}. Check whether the browser is asking for permission.`,
  stopped: `Stopped waiting. It may still have been ${past}, so check before you try again.`,
  sent: capital(past),
  notInHistory: `${capital(past)}, but not saved to the history on this device.`,
  addFirst: `Add an annotation first, then ${verb}.`,
  imageStays: `Text only: the image is not ${past}. Export can copy or download it.`,
  onlyReferences: `The numbered image is not ${past}, only the text and your reference images. Export can copy or download it.`,
  referencesStay: `Your reference images are not ${past}. They stay here. Use Download in the export menu, or another output.`,
  failed: (detail: string) =>
    `${capital(doing)} failed${detail}. Your annotations are kept, try again.`,
  /** `what`: see `missing`. */
  someStay: (what: string) => `Not ${past}: ${what}. Everything stays here.`,
  without: (what: string) => `${capital(past)} without ${what}. Everything is still here.`,
  /** The step that offers the image comes again after the text, so the same button leads to it. */
  imageNotYet: `Text ${past}. The image is not ${past} yet. Press “${named(own.action)}” again, then ${verb} the image.`,
  /** `menu`: the name of the export menu. */
  imageInMenu: (menu: string) =>
    `Text ${past}. The image is not ${past}. Use “${named(menu)}” to copy or download it.`,
  /** Nothing here could have given the image, so this is all there was to do. */
  doneWithoutImage: `${capital(past)} without the image.`,
  /** `reason`: the end of a sentence. */
  imageLeftOut: (reason: string) => `The image is not ${past}: ${reason}.`,
});

export type Wording = ReturnType<typeof deliveryEn>;

/** Everything the layer says, one section for each part of it. */
const EN = {
  language: 'en' as Language,
  /** For the `lang` attribute: screen readers and fonts go by it. */
  locale: 'en',
  note: {
    group: 'Annotation',
    name: 'Note',
    placeholder: 'Add a note',
    save: 'Save annotation',
    saveShort: 'Save',
    cancelHint: 'Esc cancel',
    shortcutHint: '↵ Save · ⇧↵ Line',
    shapePin: 'Pin',
    shapeBox: 'Area',
    shapeArrow: 'Arrow',
    waiting: 'Saves as soon as the image is ready',
    drop: 'Drop images to attach them',
    remove: 'Delete annotation',
    counter: (count: string, max: string) => `${count} / ${max} characters`,
    tooLong: (over: string) => `Too long by ${over} characters. Shorten it to save.`,
    discarded: 'Note discarded',
    undo: 'Undo',
    emptied: 'An empty note is not saved, so it was restored. Use the delete button to remove it.',
  },
  images: {
    attach: 'Attach reference image',
    attachTitle: () => `Attach reference image (or paste with ${keyLabel('V')})`,
    list: 'Reference images',
    open: (index: number, count: number) => `Reference image ${index} of ${count}`,
    remove: (index: number) => `Remove reference image ${index}`,
    closeView: 'Close larger image',
    comma: ', ',
    or: ' or ',
    file: (name: string) => `“${name}”`,
    /** An image without a name of its own, by its place in the strip. */
    nameless: (index: number) => `Image ${index}`,
    /** At most three `names`; `more` stand for the rest. */
    files: (names: string[], more: number) => {
      const all = more > 0 ? [...names, `${more} more`] : names;
      return all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
    },
    wrongType: (files: string, count: number, types: string) =>
      `${files} ${plural(count, 'is not an image', 'are not images')} that can be attached. Use ${types}.`,
    tooMany: (files: string, count: number, max: string) =>
      `Up to ${max} images per annotation: ${files} ${plural(count, 'was', 'were')} left out. Remove one to add another.`,
    tooLarge: (files: string, count: number, limit: string) =>
      `${files} ${plural(count, 'is', 'are')} larger than ${limit}. Add ${plural(count, 'a smaller copy', 'smaller copies')}.`,
    unreadable: (files: string, count: number) =>
      `${files} could not be read. Add ${plural(count, 'another image', 'other images')}.`,
    smaller: (before: string, after: string) =>
      `Attached as a smaller copy: ${before} is now ${after}.`,
    lost: (seq: number) =>
      `An image of annotation ${seq} could not be read and was left out. Open it to add another one.`,
    held: (count: number) =>
      plural(count, 'Click where this image belongs', 'Click where these images belong'),
    dropHeld: 'Discard pasted image',
  },
  pins: {
    draft: 'New annotation',
    name: (seq: number, content: string) => `Annotation ${seq}: ${content}`,
    images: (count: number) => plural(count, '1 image', `${count} images`),
    attached: (count: number) => plural(count, '1 image attached', `${count} images attached`),
    list: 'Annotations',
    join: ', ',
  },
  toolbar: {
    name: 'Annotation tools',
    move: 'Move toolbar',
    moveHow: 'Move toolbar. Drag, or use the arrow keys',
    annotate: 'Annotate',
    arrow: 'Arrow',
    blackOut: 'Black out an area',
    retake: 'Retake screenshot',
    inspect: 'Dev info',
    theme: 'Theme',
    /** Follows the keys. */
    pasteImage: 'paste image',
    export: 'Export',
    close: 'Close annotator',
    dismiss: 'Dismiss message',
    withKey: (label: string, key: string) => `${label} (${key})`,
  },
  /** `narrow`: in a small window about 80 px are left beside the buttons. */
  hints: {
    loading: { wide: 'Loading image…', narrow: 'Loading…' },
    noImage: { wide: 'Image unavailable', narrow: 'No image' },
    start: { wide: 'Click or drag to annotate', narrow: 'Click or drag' },
    arrow: { wide: 'Drag to draw an arrow', narrow: 'Drag arrow' },
    arrowBend: {
      wide: 'Drag midpoint to bend, double-click to straighten',
      narrow: 'Drag to bend',
    },
    blackOut: { wide: 'Drag to black out an area', narrow: 'Drag to hide' },
    select: { wide: 'Drag to select an area', narrow: 'Drag an area' },
    count: (count: number) => ({
      wide: `${count} ${plural(count, 'annotation', 'annotations')}, click to add`,
      narrow: `${count} added`,
    }),
  },
  tools: {
    canvas: 'Image to annotate',
    selected: 'Selected area',
    copySelected: 'Copy',
    downloadSelected: 'Download',
    removeArea: (index: number) => `Remove black area ${index}`,
    flipArrow: 'Flip arrow',
    bendArrow: 'Drag to bend arrow, double-click to straighten',
    moveArrowStart: 'Move arrow start',
    moveArrowEnd: 'Move arrow end',
    resizeArea: 'Resize area',
  },
  menu: {
    name: 'Export',
    copyText: 'Copy text',
    copyNumbered: 'Copy numbered image',
    downloadWithText: 'Download image, copy Markdown',
    copyScreenshot: 'Copy screenshot',
    downloadScreenshot: 'Download screenshot',
    copyJson: 'Copy JSON',
    downloadJson: 'Download JSON',
    select: 'Select an area…',
    otherSite:
      'This image comes from another site, so image exports may be blocked. Copy text always works.',
    empty: 'Add an annotation to copy its text or a numbered image.',
    /** `action`: the main button. */
    noReferences: (action: string) =>
      `Copying leaves your reference images out. Use Download or ${action} to get their files.`,
    notInstalled: 'Greyed out exports need an output plugin that is not installed.',
  },
  delivery: {
    send: deliveryEn(
      {
        action: 'Send',
        confirm: 'Send now',
        done: 'Sent',
        promise: 'This is exactly what leaves the page.',
      },
      { verb: 'send', doing: 'sending', past: 'sent' },
    ),
    clipboard: deliveryEn(
      {
        action: 'Copy for AI',
        confirm: 'Copy',
        done: 'Copied. Paste it into your AI chat.',
        promise: 'This is exactly what will be copied.',
      },
      { verb: 'copy', doing: 'copying', past: 'copied' },
    ),
    download: deliveryEn(
      {
        action: 'Download',
        confirm: 'Download',
        done: 'Downloaded. Attach it to your AI chat.',
        promise: 'This is exactly what will be downloaded.',
      },
      { verb: 'download', doing: 'downloading', past: 'downloaded' },
    ),
    'clipboard-and-download': deliveryEn(
      {
        action: 'Copy and download',
        confirm: 'Copy and download',
        done: 'Text copied, image downloaded. Bring both into your AI chat.',
        promise: 'This is exactly what will be copied and downloaded.',
      },
      {
        verb: 'copy and download',
        doing: 'copying and downloading',
        past: 'copied or downloaded',
      },
    ),
  } satisfies Record<Exclude<OutputDelivery, { sendsTo: string }> | 'send', Wording>,
  /** What did not leave. */
  missing: {
    annotations: 'your annotations',
    someAnnotations: (seqs: readonly number[]) =>
      `${plural(seqs.length, 'annotation', 'annotations')} ${seqs.join(', ')}`,
    references: 'your reference images',
    someReferences: (count: number, total: number, seqs: readonly number[]) =>
      `${count} of your ${total} reference images (${plural(seqs.length, 'annotation', 'annotations')} ${seqs.join(', ')})`,
  },
  preview: {
    content: 'Content to send',
    preparing: 'Preparing…',
    back: 'Back',
    retry: 'Try again',
    stopWaiting: 'Stop waiting',
    /** Around the address of the receiver. */
    goesTo: ['It goes to ', '.'] as [before: string, after: string],
    image: 'Image',
    numbered: 'Numbered image',
    detail: (seq: number) => `Detail ${seq}`,
    asLink: (caption: string, url: string) => `${caption}, sent as a link: ${url}`,
    textFirst:
      'The text is copied first. The image is offered right after, because many chats keep only one of them when both are pasted at once.',
    imageFirst:
      'The image is copied first. The text is offered right after, because many chats keep only one of them when both are pasted at once.',
    noImage: 'Text only: there is no image to go with it.',
    annotationsStay: 'Your annotations are not part of this image. They stay here.',
  },
  handoff: {
    copied: 'Copied. Paste it into your AI chat.',
    imageCopied: 'Image copied. Paste it into your AI chat.',
    imageFollowed: 'Image copied. Paste it into the same chat.',
    imageDownloaded: 'Image downloaded. Attach it to the same chat.',
    textCopied: 'Text copied. Paste it into your AI chat.',
    textFollowed: 'Text copied. Paste it into the same chat.',
    textNext:
      'Your annotations come next. Paste the image first, because copying the text replaces it.',
    imageNext: (isNumbered: boolean) =>
      `The ${isNumbered ? 'numbered image' : 'image'} comes next. Paste the text first, because copying the image replaces the text.`,
    downloadNext: (isNumbered: boolean) =>
      `The ${isNumbered ? 'numbered image' : 'image'} comes next. Download it and attach it to the same chat.`,
    replacedText: 'It replaced the text in the clipboard.',
    replacedImage: 'It replaced the image in the clipboard.',
    holdsText: 'The clipboard still holds the text.',
    holdsImage: 'The clipboard still holds the image.',
    holdsImageTextNext: 'The clipboard still holds the image. Your annotations come next.',
    copyImage: 'Copy image',
    copyImageAgain: 'Copy image again',
    downloadImage: 'Download image',
    copyText: 'Copy text',
    copyTextAgain: 'Copy text again',
    copying: 'Copying…',
    done: 'Done',
    files: (names: readonly string[]) =>
      `Attach from your downloads folder too: ${names.join(', ')}`,
  },
  notices: {
    notLoaded: 'The image could not be loaded. Close and open it again.',
    preparingText: 'Preparing text…',
    preparingImage: 'Preparing image…',
    preparingBoth: 'Preparing image and text…',
    textCopied: 'Text copied',
    imageCopied: 'Image copied',
    imageDownloaded: 'Image downloaded',
    jsonCopied: 'JSON copied',
    jsonDownloaded: 'JSON downloaded',
    bothDone: 'Image downloaded, Markdown with its file name copied',
    filesDone:
      'Images downloaded and Markdown copied. If the browser asks, allow it to save several files.',
    savingHistory: 'Saving to the history on this device…',
    stillSaving: 'Still saving to the history on this device.',
    saveAgain: 'Save again',
    closeUnsaved: 'Close without saving',
  },
  retake: {
    name: 'Retake screenshot',
    captureNow: 'Capture now',
    delay5s: '5s delay',
    back: 'Back',
    cancel: 'Cancel',
    countdown: (seconds: number) => `${seconds}s`,
    switchEngine: 'Switch capture engine',
    engineDisplayMedia: 'Browser screen capture',
    engineSnapdom: 'Page DOM capture',
    pressSpace: 'Press Space to capture',
  },
  inspector: {
    title: 'Dev info',
    close: 'Close dev info',
    selector: 'Selector',
    testId: 'Test ID',
    aria: 'ARIA',
    state: 'State',
    source: 'Source',
    props: 'Props',
    styles: 'Styles',
    consoleErrors: 'Console errors',
    failedRequests: 'Failed requests',
    target: 'Target',
    destination: 'Destination',
    copy: 'Copy',
    copied: 'Copied',
    empty: 'No details captured',
    confidenceHigh: 'High match',
    confidenceLow: 'Low match',
    confidenceStale: 'Stale',
    crossOriginIframe: 'Cross-origin iframe',
    detached: 'Element detached from page',
    unavailable: 'Unavailable',
  },
  theme: {
    label: 'Theme',
    light: 'Light',
    dark: 'Dark',
    auto: 'System',
    switchToLight: 'Switch to light theme',
    switchToDark: 'Switch to dark theme',
    switchToAuto: 'Follow system theme',
  },
  confirm: {
    /** Asked with and without a stored draft, and after a copy that left the picture out. */
    question: { wide: 'Close and lose your annotations?', narrow: 'Lose your annotations?' },
    keep: 'Keep',
    discard: 'Discard',
  },
  errors: {
    /** Added to a sentence, before its end. */
    detail: (message: string) => ` (${message})`,
    pixelsBlocked:
      'The site hosting this image does not allow reading its pixels. Copy text still works.',
    /** Without a claim about the site, for outputs that give no reason. */
    pixelsMissing: 'The pixels of this image are not available. Copy text still works.',
    /** The same two as the end of a sentence. */
    blockedReason: 'the site hosting it does not allow reading its pixels',
    missingReason: 'its pixels are not available',
    /** `message`: a sentence without its full stop, from whoever asked for the picture. */
    lost: (message: string) => `${message}. Copy text still works.`,
    lostReason: (message: string) =>
      message.replace(/^(The|It|This) /, (word) => word.toLowerCase()),
    undrawn: 'The image could not be drawn',
    unchecked: 'Part of this page could not be checked for sensitive fields.',
    stalled:
      'The clipboard is not responding. Check whether the browser is asking for permission, then try again.',
    clipboardRefused: 'The browser blocked clipboard access. Allow it for this site and try again.',
    noClipboard: 'This page cannot use the clipboard. Download the image instead.',
    noClipboardHere:
      'This page cannot use the clipboard. Select the content here and copy it yourself, or go back and download the image from Export.',
    hiddenPicture: (seq: number | null) =>
      `A reference image is the same picture that you blacked out. Remove it from ${seq === null ? 'its annotation' : `annotation ${seq}`}, then try again.`,
    noText: 'This output has no text. Choose another output.',
    noImage: 'This output has no image. Choose another output.',
    notPng: 'This output is not a PNG image. Choose another output.',
    noTextAnywhere: 'No output has text, so there is none to copy.',
    redaction: 'Hidden areas could not be removed safely, so nothing left the page.',
    storage: 'Not saved on this device. Your annotations stay open here.',
    other: (detail: string) =>
      `That did not work${detail}. Your annotations are kept, try again.`,
  },
  opening: {
    name: 'Annotator',
    retry: 'Try again',
    brokenFile: 'This file could not be opened as an image. Close, then paste or choose another one.',
    failed: 'This image could not be opened for annotating. Try again, or close.',
    unsupported: 'This is not a picture that can be annotated. Close to go back.',
    draftInUse:
      'Opened without your saved annotations: this image is still in use elsewhere. New ones are not saved.',
    noDrafts: 'This page cannot save annotations. New ones are gone when you close.',
  },
};

export type Strings = typeof EN;

const deliveryZh = (
  own: Pick<Wording, 'action' | 'confirm' | 'done' | 'promise'>,
  verb: string,
  /** What may have happened when nobody waited for the end: of two steps perhaps only one. */
  either = verb,
): Wording => ({
  ...own,
  title: `${verb}前请核对`,
  tooltip: `先核对，再${verb}`,
  as: '输出方式',
  busy: `正在${verb}…`,
  slow: `还在${verb}。请看看浏览器是不是在等你授权。`,
  stopped: `已停止等待。内容可能已经${either}，重试前请先确认。`,
  sent: `已${verb}`,
  notInHistory: `已${verb}，但没能存进本机历史记录。`,
  addFirst: `请先添加标注，再${verb}。`,
  imageStays: `只${verb}文字，不含图片。图片可以从“导出”里复制或下载。`,
  onlyReferences: `只${verb}文字和参考图，不含标号图。标号图可以从“导出”里复制或下载。`,
  referencesStay: `不会${verb}参考图，参考图还留在这里。需要的话，请用“导出”里的下载，或换一种输出方式。`,
  failed: (detail) => `${verb}失败${detail}。标注都还在，请重试。`,
  someStay: (what) => `不会${verb}${what}。所有内容都还留在这里。`,
  without: (what) => `已${verb}，但不含${what}。所有内容都还在这里。`,
  imageNotYet: `文字已${either}，图片还没${either}。再点「${named(own.action)}」，接着${verb}图片。`,
  imageInMenu: (menu) => `文字已${either}，图片没有${either}。可以点「${named(menu)}」复制或下载图片。`,
  doneWithoutImage: `已${verb}，但不含图片。`,
  imageLeftOut: (reason) => `不会${verb}图片：${reason}。`,
});

const ZH = {
  language: 'zh',
  locale: 'zh-CN',
  note: {
    group: '标注',
    name: '备注',
    placeholder: '添加备注',
    save: '保存标注',
    saveShort: '保存',
    cancelHint: 'Esc 取消',
    shortcutHint: '↵ 保存 · ⇧↵ 换行',
    shapePin: '标记',
    shapeBox: '框选',
    shapeArrow: '箭头',
    waiting: '图片处理好后会自动保存',
    drop: '松开即可添加图片',
    remove: '删除标注',
    counter: (count, max) => `${count} / ${max} 个字符`,
    tooLong: (over) => `超出 ${over} 个字符，删短后才能保存。`,
    discarded: '已放弃这条备注',
    undo: '撤销',
    emptied: '空备注不会保存，已恢复原来的内容。要删除请点删除按钮。',
  },
  images: {
    attach: '添加参考图',
    attachTitle: () => `添加参考图（也可以按 ${keyLabel('V')} 粘贴）`,
    list: '参考图',
    open: (index, count) => `参考图 ${index}，共 ${count} 张`,
    remove: (index) => `移除参考图 ${index}`,
    closeView: '关闭大图',
    comma: '、',
    or: ' 或 ',
    file: (name) => `“${name}”`,
    nameless: (index) => `图片 ${index}`,
    files: (names, more) => {
      // A number needs a blank before Chinese text, a quotation mark does not.
      const all = names.join('、').replace(/\d$/, '$& ');
      return more > 0 ? `${all}等 ${names.length + more} 个文件` : all;
    },
    wrongType: (files, _count, types) => `${files}不是可添加的图片，请使用 ${types}。`,
    tooMany: (files, _count, max) => `每条标注最多 ${max} 张图，${files}没有添加。先移除一张再添加。`,
    tooLarge: (files, _count, limit) => `${files}超过 ${limit}，请换小一些的。`,
    unreadable: (files) => `${files}无法读取，请换一张。`,
    smaller: (before, after) => `图片压缩后已添加：${before} 变为 ${after}。`,
    lost: (seq) => `标注 ${seq} 有一张图无法读取，没有添加。可以打开标注重新添加。`,
    held: () => '点击要放图片的位置',
    dropHeld: '放弃粘贴的图片',
  },
  pins: {
    draft: '新标注',
    name: (seq, content) => `标注 ${seq}：${content}`,
    images: (count) => `${count} 张图`,
    attached: (count) => `附 ${count} 张图`,
    list: '标注',
    join: '，',
  },
  toolbar: {
    name: '标注工具',
    move: '移动工具条',
    moveHow: '移动工具条，可以拖动，也可以按方向键',
    annotate: '标注',
    arrow: '箭头',
    blackOut: '涂黑区域',
    retake: '重新截屏',
    inspect: '开发信息',
    theme: '外观主题',
    pasteImage: '粘贴图片',
    export: '导出',
    close: '关闭标注工具',
    dismiss: '关闭提示',
    withKey: (label, key) => `${label}（${key}）`,
  },
  hints: {
    loading: { wide: '正在加载图片…', narrow: '加载中…' },
    noImage: { wide: '图片无法显示', narrow: '没有图片' },
    start: { wide: '点击或拖动来标注', narrow: '点击或拖动' },
    arrow: { wide: '拖动来画箭头', narrow: '拖动箭头' },
    arrowBend: { wide: '拖动中点弯曲，双击拉直', narrow: '拖动弯曲' },
    blackOut: { wide: '拖动来涂黑一块区域', narrow: '拖动涂黑' },
    select: { wide: '拖动来框选一块区域', narrow: '拖动框选' },
    count: (count) => ({ wide: `${count} 条标注，点击继续添加`, narrow: `${count} 条标注` }),
  },
  tools: {
    canvas: '要标注的图片',
    selected: '选中的区域',
    copySelected: '复制',
    downloadSelected: '下载',
    removeArea: (index) => `删除涂黑区域 ${index}`,
    flipArrow: '反转箭头方向',
    bendArrow: '拖动弯曲箭头，双击拉直',
    moveArrowStart: '移动箭头起点',
    moveArrowEnd: '移动箭头终点',
    resizeArea: '调整选区大小',
  },
  menu: {
    name: '导出',
    copyText: '复制文字',
    copyNumbered: '复制标号图',
    downloadWithText: '下载图片并复制 Markdown',
    copyScreenshot: '复制截图',
    downloadScreenshot: '下载截图',
    copyJson: '复制 JSON',
    downloadJson: '下载 JSON',
    select: '框选区域…',
    otherSite: '这张图来自其他网站，图片可能无法导出。“复制文字”一直能用。',
    empty: '添加标注后，就能复制文字或标号图。',
    noReferences: (action) => `复制时不含参考图。要拿到参考图文件，请用“下载”或“${action}”。`,
    notInstalled: '灰色的导出项需要对应的输出插件，目前没有安装。',
  },
  delivery: {
    send: deliveryZh(
      {
        action: '发送',
        confirm: '确认发送',
        done: '已发送',
        promise: '发出去的就是下面这些内容。',
      },
      '发送',
    ),
    clipboard: deliveryZh(
      {
        action: '复制给 AI',
        confirm: '复制',
        done: '已复制，请粘贴到 AI 对话里。',
        promise: '复制的就是下面这些内容。',
      },
      '复制',
    ),
    download: deliveryZh(
      {
        action: '下载',
        confirm: '下载',
        done: '已下载，请添加到 AI 对话里。',
        promise: '下载的就是下面这些内容。',
      },
      '下载',
    ),
    'clipboard-and-download': deliveryZh(
      {
        action: '复制并下载',
        confirm: '复制并下载',
        done: '文字已复制，图片已下载，请都放进 AI 对话里。',
        promise: '复制和下载的就是下面这些内容。',
      },
      '复制并下载',
      '复制或下载',
    ),
  },
  missing: {
    annotations: '标注',
    someAnnotations: (seqs) => `标注 ${seqs.join('、')}`,
    references: '参考图',
    someReferences: (count, total, seqs) =>
      ` ${total} 张参考图中的 ${count} 张（标注 ${seqs.join('、')}）`,
  },
  preview: {
    content: '将要输出的内容',
    preparing: '正在准备…',
    back: '返回',
    retry: '重试',
    stopWaiting: '停止等待',
    goesTo: ['内容会发送到 ', '。'],
    image: '图片',
    numbered: '标号图',
    detail: (seq) => `标注 ${seq} 的局部图`,
    asLink: (caption, url) => `${caption}，以链接发送：${url}`,
    textFirst: '先复制文字，再复制图片。图文一起粘贴时，很多 AI 对话只会留下其中一样。',
    imageFirst: '先复制图片，再复制文字。图文一起粘贴时，很多 AI 对话只会留下其中一样。',
    noImage: '只有文字，没有可以一起带上的图片。',
    annotationsStay: '这张图不含你的标注，标注还留在这里。',
  },
  handoff: {
    copied: '已复制，请粘贴到 AI 对话里。',
    imageCopied: '图片已复制，请粘贴到 AI 对话里。',
    imageFollowed: '图片已复制，请粘贴到同一个对话里。',
    imageDownloaded: '图片已下载，请添加到同一个对话里。',
    textCopied: '文字已复制，请粘贴到 AI 对话里。',
    textFollowed: '文字已复制，请粘贴到同一个对话里。',
    textNext: '接下来复制标注文字。请先粘贴图片再复制，否则图片会被文字覆盖。',
    imageNext: (isNumbered) =>
      `接下来复制${isNumbered ? '标号图' : '图片'}。请先粘贴文字再复制，否则文字会被图片覆盖。`,
    downloadNext: (isNumbered) =>
      `接下来是${isNumbered ? '标号图' : '图片'}。请下载，再添加到同一个对话里。`,
    replacedText: '剪贴板里的文字已换成图片。',
    replacedImage: '剪贴板里的图片已换成文字。',
    holdsText: '剪贴板里还是文字。',
    holdsImage: '剪贴板里还是图片。',
    holdsImageTextNext: '剪贴板里还是图片。接下来复制标注文字。',
    copyImage: '复制图片',
    copyImageAgain: '再次复制图片',
    downloadImage: '下载图片',
    copyText: '复制文字',
    copyTextAgain: '再次复制文字',
    copying: '正在复制…',
    done: '完成',
    files: (names) => `下载文件夹里的参考图也要添加：${names.join('、')}`,
  },
  notices: {
    notLoaded: '图片加载失败，请关闭后重新打开。',
    preparingText: '正在准备文字…',
    preparingImage: '正在准备图片…',
    preparingBoth: '正在准备图片和文字…',
    textCopied: '文字已复制',
    imageCopied: '图片已复制',
    imageDownloaded: '图片已下载',
    jsonCopied: 'JSON 已复制',
    jsonDownloaded: 'JSON 已下载',
    bothDone: '图片已下载，带文件名的 Markdown 已复制',
    filesDone: '图片已下载，Markdown 已复制。如果浏览器询问，请允许下载多个文件。',
    savingHistory: '正在存进本机历史记录…',
    stillSaving: '还在存进本机历史记录。',
    saveAgain: '重新保存',
    closeUnsaved: '不保存，直接关闭',
  },
  retake: {
    name: '重新截屏',
    captureNow: '立即截屏',
    delay5s: '延时 5 秒',
    back: '返回',
    cancel: '取消',
    countdown: (seconds) => `${seconds} 秒`,
    switchEngine: '切换截屏方式',
    engineDisplayMedia: '浏览器截屏',
    engineSnapdom: '页面 DOM 截屏',
    pressSpace: '按空格键立即截屏',
  },
  inspector: {
    title: '开发信息',
    close: '关闭开发信息',
    selector: '选择器',
    testId: '测试 ID',
    aria: 'ARIA',
    state: '状态',
    source: '源码组件',
    props: '组件属性',
    styles: '计算样式',
    consoleErrors: '控制台错误',
    failedRequests: '失败请求',
    target: '目标元素',
    destination: '指向元素',
    copy: '复制',
    copied: '已复制',
    empty: '未采集到开发信息',
    confidenceHigh: '精准匹配',
    confidenceLow: '模糊匹配',
    confidenceStale: '页面已变动',
    crossOriginIframe: '位于跨域内嵌框架中',
    detached: '元素已从页面移除',
    unavailable: '不可用',
  },
  theme: {
    label: '外观主题',
    light: '浅色',
    dark: '深色',
    auto: '跟随系统',
    switchToLight: '切换到浅色主题',
    switchToDark: '切换到深色主题',
    switchToAuto: '切换为跟随系统主题',
  },
  confirm: {
    question: { wide: '关闭后标注就没有了，确定关闭吗？', narrow: '关闭并放弃标注？' },
    keep: '继续标注',
    discard: '放弃标注',
  },
  errors: {
    detail: (message) => `（${message}）`,
    pixelsBlocked: '这张图所在的网站不允许读取图片内容。“复制文字”还能用。',
    pixelsMissing: '读取不到这张图的内容。“复制文字”还能用。',
    blockedReason: '它所在的网站不允许读取图片内容',
    missingReason: '读取不到图片内容',
    lost: (message) => `${message}。“复制文字”还能用。`,
    lostReason: (message) => message,
    undrawn: '图片生成失败',
    unchecked: '这个网页有一部分无法检查，里面可能有敏感内容。',
    stalled: '剪贴板没有反应。请看看浏览器是不是在等你授权，然后重试。',
    clipboardRefused: '浏览器不允许使用剪贴板。请为这个网站开启权限，然后重试。',
    noClipboard: '这个网页不能使用剪贴板，请改为下载图片。',
    noClipboardHere:
      '这个网页不能使用剪贴板。请在这里选中内容自己复制，或者返回，从“导出”里下载图片。',
    hiddenPicture: (seq) =>
      `有一张参考图就是你涂黑过的那张图。请把它从${seq === null ? '标注里' : `标注 ${seq} 里`}移除，然后重试。`,
    noText: '这种输出方式没有文字，请换一种。',
    noImage: '这种输出方式没有图片，请换一种。',
    notPng: '这种输出方式给出的不是 PNG 图片，请换一种。',
    noTextAnywhere: '所有输出方式都没有文字，这里无法复制文字。',
    redaction: '无法确认涂黑的内容已经去掉，所以什么都没有发出去。',
    storage: '没能保存到本机。标注还留在这里。',
    other: (detail) => `操作没有成功${detail}。标注都还在，请重试。`,
  },
  opening: {
    name: '标注工具',
    retry: '重试',
    brokenFile: '这个文件打不开，可能不是图片。请关闭，再粘贴或选择另一张。',
    failed: '这张图无法打开，不能标注。请重试或关闭。',
    unsupported: '这不是能标注的图片，请关闭返回。',
    draftInUse: '没有打开之前保存的标注：这张图正在别处使用。新的标注不会保存。',
    noDrafts: '这个网页无法保存标注，关闭后新的标注就没有了。',
  },
} satisfies Strings;

type ExactKeys<A, B> =
  A extends (...args: never[]) => unknown
    ? B extends (...args: never[]) => unknown
      ? true
      : false
    : A extends readonly unknown[]
      ? B extends readonly unknown[]
        ? true
        : false
      : A extends Record<string, unknown>
        ? B extends Record<string, unknown>
          ? [Exclude<keyof A, keyof B>, Exclude<keyof B, keyof A>] extends [never, never]
            ? false extends { [K in keyof A]: K extends keyof B ? ExactKeys<A[K], B[K]> : false }[keyof A]
              ? false
              : true
            : false
          : false
        : true;
const _assertEnZhParity: ExactKeys<typeof EN, typeof ZH> = true;
void _assertEnZhParity;

/** `auto` goes by the browser: Chinese for every Chinese locale, English for the rest. */
export const stringsFor = (language: string = 'auto'): Strings =>
  /^zh\b/i.test(language === 'auto' ? navigator.language : language) ? ZH : EN;
