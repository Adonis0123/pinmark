# @ua/core

标注契约、几何换算、脱敏出口、提示词预算、会话状态机和插件调度。纯 TypeScript，运行时零依赖，不引用任何浏览器页面或扩展 API。

`dist/` 不入库。新检出后先跑 `pnpm --filter @ua/core build`，其他包才能解析到 `@ua/core`。

## 导出清单

| 分组 | 导出 |
| --- | --- |
| 类型 | `src/types.ts` 里的全部类型，包括 `ArrowShape`、`InteractiveState`、`DomMatch`（含 `textTruncated`、`interactiveState`、`source.propKeys`、`source.safeProps`）、`AnnotationItem['enrichment']['toDom']`、`CaptureResult['pendingFrame']`、`OutputPayload`（含 `kind: 'json'`）、`MarkdownFormatOptions`、`OutputHelpers`、`OutputImageHelpers`、`ImageCompositor`、`EnvContext`、`CaptureOwnership`、`AnnotatorPlugin`、`SessionAsset`、`OutputAttachment` |
| 会话 | `createSession` `addItem` `updateItem` `removeItem` `addRedactionMask` `removeRedactionMask` `setEnvironment` `applyEnrichment` `restoreSession` |
| 参考图 | `createAttachment` `addAttachment` `removeAttachment` `attachmentsOf` `listAttachments` `verifyAttachments` `readImageMime` `assertAttachments` `resolveAttachmentLimits` `MAX_ATTACHMENTS_PER_ITEM` `MAX_ATTACHMENT_BYTES` `ATTACHMENT_MIME_TYPES` |
| 几何 | `computeRenderedMediaRect` `computeVisibleMediaRect` `clientPointToPct` `pctToClientPoint` `bboxPctToClientRect` `bboxPctFromPoints` `bitmapPointToCss` `cssPointToBitmap` `bboxPctToBitmapRect` `arrowQuadraticPoints` `arrowDelta` `arrowBoundsPct` `flipArrow` `nudgeShape` `resizeBox` `MAX_ARROW_BEND` `MIN_BOX_PCT`（及类型 `ArrowCurve`、`ArrowDelta`、`BoxCorner`、`CardinalDirection`） |
| 校验 | `assertPointPct` `assertBBoxPct` `assertShape` `assertFrame` `validateSession` `parseEnvContext` `isEnvContext` `isSameCaptureOwnership` |
| 文本与 JSON | `formatPct` `formatShape` `formatItemLine` `formatImageEditPrompt` `formatAnnotatedMarkdown` `formatSessionJson` `formatEnvironment` `fenceUntrusted` `DEFAULT_MAX_MARKDOWN_BYTES` |
| 脱敏 | `redactOutputPayload` `redactData` `redactText` `createRedactionLedger` `DEFAULT_REDACTION_RULES` `resolveRedactionRules` `MAX_TEXT_SNIPPET` `REDACTED` |
| 调度 | `createPluginHost` |
| 错误 | `ValidationError` `GeometryError` `PluginError` `CaptureError` `StorageError` `RedactionError` `HiddenPictureError` `OutputError` `isPinmarkError` |

## 接入

```ts
import { addItem, createPluginHost } from '@ua/core';

const host = createPluginHost({ host: 'sdk', plugins, compositor });
const { failed } = await host.setup(); // 必须先调用；失败的插件会被跳过

let session = addItem(current, { shape, comment }); // 新标注是 items 的最后一个
await host.enrichItem({
  itemId: session.items.at(-1)!.id,
  getSession: () => session,
  commit: (next) => { session = next; },
});
```

- `updateItem` 会让 item 的 `revision` 加一，在途的增强结果随之作废（`status: 'stale'`）。改完要再调一次 `enrichItem`。评论框打字时用本地草稿，确认时才提交一次。
- 改形状会清空该标注的 `enrichment`（含 `dom` 与箭头的 `toDom`），因为它描述的是旧位置。
- 在别处截的帧（例如扩展后台）用 `host.attachFrame(result, { target })` 登记，增强插件才能拿到 `prepared` 和 `runtimeCapabilities`。`CaptureResult.pendingFrame` 仅用于运行时异步升级高清帧，不进持久化结构。

## 箭头与直接操作几何

`src/geometry.ts` 提供的纯数学函数同时服务于 `@ua/ui` 的 SVG 渲染与 `@ua/browser` 的 Canvas 2D 合成，保证像素与百分比坐标系下 1:1 一致：

- `arrowQuadraticPoints(start, end, bend = 0, options?)`：按中点法向矢高 `bend`（夹取到 `[-50, 50]`，单位为弦长百分比）计算二次贝塞尔控制点、曲线中点、末端切线角与自动缩短的箭头长度（短箭头不翻转）。
- `arrowDelta(shape)`：计算 `dx`、`dy`、欧氏距离与屏幕坐标系八方向（`-y` 为 `'N'`）；`formatShape` 据此输出 `(from x: ..., y: ... -> to x: ..., y: ..., Δx: ..., Δy: ..., dir: ...)`（非零曲率附 `, bend: ...%`）。
- `arrowBoundsPct(shape)`：计算覆盖起终点及二次贝塞尔极值点的紧致 `[0..100]` 包围盒，供遮挡重合检测与裁剪使用。
- `flipArrow(shape)`、`nudgeShape(shape, dxPct, dyPct)`、`resizeBox(bbox, corner, targetPct, minPct)`：保持边界夹取且不压缩框体/箭头尺寸，框体缩放保证不小于 `MIN_BOX_PCT`（`0.5`）。

## 提示词 32 KB 渐进预算与结构化 JSON

- `formatAnnotatedMarkdown(session, options)` 默认将总 UTF-8 字节数控制在 `DEFAULT_MAX_MARKDOWN_BYTES`（`32_768`，传 `maxBytes: 0` 关闭裁剪）。`## User annotations` 永远不被修改或丢弃；超限时依次缩减 `Untrusted page data`：
  1. 移除 `dom` / `toDom` 中的 `computedStyles`。
  2. 移除 `source.safeProps`、`source.propKeys` 与次要候选 `matches.slice(1)`。
  3. 将 `extras` 中的数组桶（如 `console-errors.entries`、`failed-requests.entries`）截留最新 3 条。
  4. 依次移除 `textSnippet`（及 `textTruncated`）、`toDom`、`extras`。
  5. 退化为 `{ _trimmed: true, reason: 'byte-budget' }`，仍超限时省略 `Untrusted page data` 节。
- `formatSessionJson(session, options)`（亦挂在 `OutputHelpers['text']` 上）生成 `{ version: 1, sessionId, createdAt, annotations, surface?, environment? }` 纯 JSON 对象。输出插件返回 `{ kind: 'json', data, filename }` 时，会经过 `redactOutputPayload` 的键感知脱敏，用户 `comment` 原样保留，其余字段全部脱敏。

## 写一个 Output 插件

```ts
import type { OutputPlugin } from '@ua/core';

export const copyPrompt: OutputPlugin = {
  id: 'copy-prompt',
  kind: 'output',
  label: 'Copy prompt',
  supports: ['sdk', 'extension'],
  async format(session, { itemIds }, { text }) {
    return { kind: 'text', text: text.formatImageEditPrompt(session, { itemIds }) };
  },
  async deliver(payload) {
    if (payload.kind === 'text') await writeClipboard(payload.text);
  },
};
```

- 发送前预览：先展示 `prepareOutput` 返回的 `payload`，再把同一个对象交给 `deliverOutput`。插件只发出其中一部分时要实现 `outgoing(payload)`，预览只展示它返回的内容。
- 剪贴板：`deliverOutput` 会同步调用 `deliver`，可以直接放进点击事件。`runOutput` 中间有异步步骤，用户激活可能过期。
- 需要在点击时才合成图片的，把 `prepareOutput(...)` 的 Promise 传给 `ClipboardItem`，不要先 `await`。

**什么时候算发完。** `deliver` 拿到的内容包含全部批注、参考图和图片，界面才把会话记为已发送并清掉草稿。缺了哪一样，界面会告诉用户，批注都保留。

- 批注有两种写法算数，脱敏出口也只原样保留这两种：
  1. `formatItemLine` 生成的整行，从行首到行尾。可以在 `text` 里，也可以在 multipart `metadata` 的任意字符串里。`formatAnnotatedMarkdown` 和 `formatImageEditPrompt` 写的就是这种行。
  2. multipart `metadata` 或 `json` payload 里的 `comment` 字段，和该标注的 `seq` 放在同一个对象里，例如 `{ seq: 1, comment: '…' }`。
- 改写、截短或缩进过的行，以 CRLF 结尾的行，都算没发出。`comment` 字段和批注原文不完全一致，或者换了字段名，也算没发出。
- 参考图按 `assetId` 核对，文本里只写文件名不算。
- 图片：插件只发文字，又没有用 `imageProblem()` 说明原因，而导出菜单里还能拿到图片时，界面会提示用户去导出。图片从导出离开后，会话才算发完。没有能给出图片的导出时，只发文字就算发完。

## 图片与遮挡

`ImageCompositor` 由 `@ua/browser` 实现，宿主应用注入。core 只定义接口，三个方法都必须先涂黑 `masks` 再画别的。

| `helpers.images` | 没有遮挡 | 有遮挡 |
| --- | --- | --- |
| `outputAsset()` | 原图，字节不变 | 涂黑后的 PNG |
| `annotated()` | 标号图 | 涂黑后的标号图 |
| `crop(region)` | 裁剪图 | 涂黑后的裁剪图 |

> **有遮挡时，合成和 `deliver` 必须在同一个 JS 上下文、同一次 `prepareOutput` 内完成。**
> 只有 `helpers.images` 返回的那个 Blob 对象能外发。`slice`、`structuredClone`、存进 IndexedDB 再读出、
> 用消息传到另一个进程，得到的都是新对象，会报 `RedactionError`，不会发送。

扩展里的正确用法：

1. 在负责发送的上下文（例如画布 iframe）里，从扩展存储读回**原图**，放进 `session.frames[0].asset`。
2. 在同一上下文创建 host 并注入 `compositor`，调用 `host.prepareOutput(id, session)`。
3. 插件在 `format` 里调用 `helpers.images.*`，把拿到的 Blob 原样放进 payload。
4. 用同一个返回值调用 `host.deliverOutput(prepared)`。

不要先在 Service Worker 合成，再把合成图传给 iframe 外发。需要跨进程时传原图，到发送的一侧再合成。

- 有遮挡时，只有链接的图片（`kind: 'url'`）不能外发，只能发文字。
- `saveDraft` 和 `pushHistory` 存的是已涂黑的图片，缺 `compositor` 时报 `StorageError`。

## 参考图

用户可以给一条标注附上参考图。图片存在 `session.assets`，标注只在 `attachmentIds` 里记 id。

```ts
const asset = await createAttachment({ blob: file, w, h }); // 核对文件头，不保留文件名
session = addItem(session, { shape, comment, attachments: [asset] });
```

- 登记图片和引用图片在同一步完成，删除标注时图片一起删除。所以取消评论不会留下没人用的图片。
- 默认上限：每条标注 4 张，每张 10 MiB，类型为 PNG、JPEG、WebP、GIF。用 `createPluginHost({ attachmentLimits })` 调整，读草稿、读历史和发送时都会检查。类型只能从 core 认得出文件头的几种里选，另有 AVIF。
- 声明的类型必须和文件头一致，否则拒绝。扩展名写错的图片，先用 `readImageMime(blob)` 读出真实类型，再改正 `type`。文件头之后的内容不检查。
- 发送时的文件名由 core 生成：`ref-<标注序号>-<第几张>.<扩展名>`，例如 `ref-1-2.png`。原始文件名可能含人名和路径，不会存进会话，也不会外发。
- 插件从 `helpers.attachments` 取参考图，放进 `bundle.attachments` 或 `multipart.files[]`，并带上 `assetId`。
- 旧草稿没有 `assets` 字段，读取时按空处理。

**参考图不受遮挡影响。** 遮挡是画在被标注图上的，参考图由用户主动附上，按原字节外发。
出口有两份名单：一份记录 `helpers.images` 返回的图，另一份按 `assetId` 记录参考图。
第二份只能由 `verifyAttachments` 产生，别处拼出来的清单会被拒绝。
参考图外发时，字节和文件名都取自名单，插件传来的 Blob 不会被采用。

存储里的 `origin` 不可信。所以有遮挡时，参考图会和页面画面、裁剪图逐字节比较，相同就报 `HiddenPictureError`。
发送、存草稿、读草稿、存历史、读历史都会比较。没有遮挡时，允许把画面本身当参考图。
比较要读图片内容，所以由 host 完成。同步的 `validateSession` 只检查结构，单独调用时发现不了这种伪造。

> **这项比较只认得出一模一样的文件。** 同一画面重新编码、缩放、裁剪，或者只改动一个字节，都识别不出来，会照常外发。
> 画面只有链接（`kind: 'url'`）时没有像素可比，也识别不出来。

撤销和重做用 `restoreSession(current, earlier)`。它让 `revision` 继续变大，在途的增强结果才不会写回旧标注。

被标注的主图和裁剪图仍放在 `frames[].asset` 和 `enrichment` 里。以后要统一存储时，把它们也登记到 `assets`，并给 `SessionAssetOrigin` 增加来源。

## 没检查到的区域

`frame.uninspectableRects` 记录画面里无法查找敏感字段的区域，例如 closed shadow root，坐标是画面百分比。
截取网页画面的一方负责填写，可以用 `@ua/browser` 的 `prepareDomSnapshot`。列表不为空时，界面会在发送预览和导出菜单里提醒用户。core 不会自动遮挡这些区域。

## 脱敏出口的限制

- 导出 `redactText(text, rules?)` 供 `@ua/browser` 在截断前对原始可见文本与 `aria-label` 先行脱敏。
- 自动识别并脱敏嵌套日志/JSON 字符串里的转义凭据（例如 `\"password\":\"...\"`、`\"token\":\"...\"`、`\"apiKey\":\"...\"`），以及自由文本中 13–19 位且通过 Luhn 校验的银行卡号（同时避开日期、时间戳、UUID 和带区号的电话号码）。
- 图片字段和 `files` 只收位图（`image/*`，不含 SVG）。文字放 `text`、`metadata` 或 `json.data`。
- Blob 没有 `type` 时按声明判断：资产看 `mime`，`annotatedPng` 和 `crops` 当 PNG。`files` 里的 Blob 必须自带 `type`，不看文件扩展名。`helpers.images` 的结果会自动补上 `image/png`。
- 自由文本里没有 scheme 的 URL 也会脱敏，例如 `/mail/998877#session=…`。普通文字里的 `2026/12`、`TCP/8080`、`#1234`、`#ff8800`、`#topic`、`#话题` 保留。
- `#` 后面的内容按这个顺序判断，命中就打码：
  1. 有连续 8 个以上字母数字，且至少一个字母。`#SECRETVALUE` 和长标签分不开，所以 `#javascript` 也会被打码。
  2. 去掉 `_` 和 `-` 后有 8 位以上，并且含有凭证词（`secret`、`token`、`apikey` 等，大小写不限），或者全是大写。例如 `#secret_key`、`#Secret-Key`。
  3. 其余保留，例如 `#main-nav`、`#getting-started`。
- `metadata` 与 `json.data` 只能是普通 JSON。`Date`、`Map`、Blob、循环引用都会报 `RedactionError`，不会发送。
- URL 默认去掉 query 值和 hash，带签名的图片链接会失效。需要保留时设 `redactionRules.keepQueryParams`。
- 用户批注原样保留的条件：文本里用 `formatItemLine` 的格式，或 JSON 里放在 `comment` 字段。其他位置照常脱敏。界面判断批注有没有发出，认的也是这两种写法，细则见「写一个 Output 插件」。
- 网页抓取内容写进文本时必须经过 `fenceUntrusted`，core 无法识别没有围起来的网页文本。

## 环境信息

采集到 `EnvContext` 后调用 `setEnvironment(session, env)`，有没有标注都用这一个字段。

`formatAnnotatedMarkdown` 与 `formatSessionJson` 的取值顺序：`options.environment` > `session.environment` > 标注里的 `extras['env-context']`。最后一种由 `env-context` 增强插件返回 `{ extras: { 'env-context': env } }` 写入。

## 坐标约定

- `contentBox` 是元素去掉边框和内边距的区域。传入的点要和它用同一套坐标。
- `clientPointToPct` 不夹取：留白返回 `letterbox`，被裁掉的部分返回 `cropped`，都不在则返回 `outside`。
- 网页视口的 `cssRect` 用带小数的视口尺寸，不用取整的宽高，也不乘 `dpr`。
- 落点读按下或抬起事件的坐标，`click` 的坐标会被取整。

## 编译选项

本包开启 `exactOptionalPropertyTypes`，其他包默认不开。可选字段没有值时请省略，不要写 `undefined`。
