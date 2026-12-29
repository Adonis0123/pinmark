# pinmark

[English](README.md)

在图片或网页上标一个点、画一个框或拉一条箭头，写下要改什么，再把带编号的图和结构化上下文交给 AI 对话，或交给你自己的应用。pinmark 是一个基于原生 Shadow DOM 的网页标注画布：装一个零依赖的 npm 包，或加一个 script 标签就能用。

![客厅示例图上的 pinmark 标注层：两个带编号的标记，第三条批注正在输入](docs/images/annotate-zh.png)

第三条批注输入完后，它交出带编号的图，以及下面这样开头的文字：

```markdown
## User annotations

Coordinates are percentages of the full image, measured from the top left.

1. (x: 82%, y: 28%) 把落地灯的光调暖一点
2. (x: 54.5%, y: 27%) 这幅画挂低一点
3. (x: 34%, y: 62%) 这个抱枕换成墨绿色的

…
```

后面还有两节，各是一段标明“不可信数据”的 JSON：`Untrusted page data`（图片信息、命中的页面元素选择器、交互状态、样式以及按需开启的诊断数据）和 `Environment`（浏览器、系统、窗口大小、页面地址和标题）。各节标题固定为英文，界面用中文时也一样。为了防止给 AI 的提示词过长，`formatAnnotatedMarkdown` 内置 32 KB 渐进字节预算（`DEFAULT_MAX_MARKDOWN_BYTES = 32_768`，可通过 `maxBytes` 调整）：始终完整保留 `## User annotations`，超限时按阶段缩减 `Untrusted page data`（依次删减 `computedStyles`、候选元素与组件属性、诊断条目上限、文本片段及附加字段）。

## 主要能力

- **落点、框选与箭头（`from -> to`）**：点击落点、拖动框选，或切换到箭头工具绘制直线或曲线箭头。拖动箭头中点可调曲率（`-50%..50%`，双击拉直），点击按钮可一键反转方向；导出坐标包含 `from`、`to`、`Δx`、`Δy`、八方向 `dir` 及可选 `bend`，DOM 增强会同时解析起点与终点元素（`dom` 与 `toDom`）。
- **画布直接操作**：直接拖动落点、框选区域或箭头起终点，拖动框选四角缩放尺寸，选中标记后可用方向键微调（默认 `0.5%`，按住 `Shift` 为 `5%`，连续微调自动合并为一次撤销记录）。
- **零依赖整页截屏与重新截屏条**：向 `annotate()` 传入 `document` 或 `{ kind: 'page' }`，即可通过内置 `page-screenshot-display-media` 插件截取当前标签页视口（基于 `getDisplayMedia`，带临时 `CaptureHandle` 错选标签页保护、自动隐藏遮罩、滚动条裁切与实时 DOM 定位）。打开**重新截屏**条后可先操作页面的下拉菜单或悬浮提示，再按**空格键**立即截屏、启用**延时 5 秒**倒计时或切换截屏引擎。
- **按需注入 DOM 重绘引擎（`page-screenshot-snapdom`）**：运行时通过 `snapdom` 选项注入兼容 `snapdom` 的页面快照函数（pinmark 本身不打包该依赖），内置空白画面检测、为 `video`/`webgl`/跨域 `iframe` 绘制斜线占位标记，并支持 `{ kind: 'page', live: true }` 边标边后台升级高清画面。
- **磁吸元素对齐**：在网页视口标注中默认开启（`magneticSnap`，页面帧默认为 `true`），鼠标悬停时以贴合可见内容的边界高亮页面元素，并将落点、框选与箭头端点吸附到元素边界及四边中点（按住 `Alt` 临时关闭，自由落点）。
- **开发信息面板与可选运行诊断**：从工具条打开**开发信息**即可查看匹配可信度、稳定 CSS 选择器（自动过滤 React/Radix/MUI/Headless UI/Antd/UUID 等动态 ID）、`testId`、ARIA、交互状态（`disabled`、`checked`、`expanded` 等）、计算样式、可选开发态 `sourceLocation` 或白名单生产态 `prodComponentHints`，以及按需开启的 `console-errors` 与 `failed-requests` 报错条目，每项均支持一键复制。
- **结构化 JSON 导出**：除 Markdown（`ai-clipboard-som`）、修图提示词（`image-edit-prompt`）、纯截图/选区截图（`screenshot-export`）和 `webhook-multipart` 外，内置 `json-export` 插件（`outputs.json`）支持在导出菜单中一键复制或下载脱敏后的 `version: 1` 结构化 JSON。
- **CSS 变量主题切换**：支持 `theme: 'light' | 'dark' | 'auto'`（默认 `'light'`），可随时调用 `annotator.setTheme(...)` 实时切换，并在 `<pinmark-annotator>` 上通过 `--pinmark-*` CSS 自定义属性覆写配色。

## 嵌进你的页面（SDK）

```bash
npm install @adonis0123/pinmark
```

```ts
import { annotate } from '@adonis0123/pinmark';

const photo = document.querySelector('img');
const button = document.querySelector('button');

if (photo && button) {
  button.onclick = () =>
    annotate(photo, {
      theme: 'auto',
      onSend: ({ text, image }) => console.log(text, image),
    });
}
```

接入只有这一段，不用自己拼装插件，这个包也没有任何运行时依赖。`text` 是 Markdown，含每条批注和它的位置；`image` 是带编号的 PNG；两者都已脱敏。

截取并标注当前网页视口（同时体验磁吸对齐、重新截屏条和可选诊断采集）：

```ts
import { createAnnotator } from '@adonis0123/pinmark';

const annotator = createAnnotator({
  theme: 'auto',
  builtins: {
    'console-errors': { enabled: true },
    'failed-requests': { enabled: true },
  },
  onSend: ({ text, image }) => console.log(text, image),
});

await annotator.open(document);
annotator.setTheme('dark');
```

不传 `onSend` 时，主按钮是**复制给 AI**：先复制同一份 Markdown，再让用户单独复制带编号的图，因为图文一起粘贴时，很多 AI 对话只会留下其中一样。要交给修图模型，可以换成另一个内置输出，它给出修图提示词和不带编号的原图：`annotate(photo, { outputs: { send: 'image-edit-prompt' } })`。

不想用构建工具，可以用包里的单个文件 `dist/pinmark.global.js`。从 `node_modules/@adonis0123/pinmark/dist/` 把它拷到页面旁边，或从提供 npm 包的 CDN 加载，例如 `https://unpkg.com/@adonis0123/pinmark@0.1.1/dist/pinmark.global.js`。它是普通脚本，会定义全局变量 `Pinmark`：用 `<script src>` 加载，不能 `import`。页面要用 `http` 方式打开（例如 `npx serve`）。双击以 `file://` 打开时，浏览器不允许脚本读取图片，发出去的就只有文字。

```html
<img id="photo" src="photo.png" alt="" />
<button id="annotate" type="button">标注</button>

<script src="pinmark.global.js"></script>
<script>
  document.querySelector('#annotate').onclick = () =>
    Pinmark.annotate(document.querySelector('#photo'));
</script>
```

全部选项、`onSend` 收到的内容、如何关掉内置插件和编写自己的插件，见 [packages/sdk/README.md](packages/sdk/README.md)（英文）。可运行的示例是 [apps/demo/index.html](apps/demo/index.html) 和 [apps/demo/src/quickstart.ts](apps/demo/src/quickstart.ts)。

## 包体积

零 npm 运行时依赖（`snapdom` 仅在运行时由调用方按需注入，不会被打包）。以下为 2026-12-29 实测体积（gzip level 9，ESM 入口经 Vite 7 压缩）：

| 入口 | 原始体积 | gzip |
| --- | --- | --- |
| `dist/pinmark.global.js`（IIFE） | 347,322 B | 119,028 B（约 119 KB） |
| `@adonis0123/pinmark`（ESM 全量入口） | 352,153 B | 126,313 B（约 126 KB） |
| `@adonis0123/pinmark/custom`（ESM，仅 `createAnnotator`） | 241,035 B | 85,367 B（约 85 KB） |

## 什么会离开你的电脑

不发送就什么都不会离开。复制或发送前，你能看到将要发出的全部内容。自动识别的密码/银行卡区域以及你手动涂黑的区域都会从所有导出的图片里去掉；如果存在未发出的手动涂黑区域，关闭前也会先确认。批注默认只存在内存里，只有主动开启 `history: true` 才会写入本机历史。

采集页面元素的可见文本和 `aria-label` 时，会**先脱敏再截断**，避免敏感信息被截断后漏网；自动跳过 `[data-private]`、`[data-sensitive]`、`.rr-mask`、`[contenteditable]`、敏感输入框以及复述输入值的 `aria-label`。所有纯文本、Markdown、multipart 和结构化 JSON 外发都统一经过 core 的单一脱敏出口，清理 URL 查询参数、本机路径、邮箱、密钥、转义 JSON 里的凭据以及自由文本中通过 Luhn 校验的银行卡号。

## 从源码运行

需要 Node 22.18 及以上和 pnpm。

```bash
git clone https://github.com/Adonis0123/pinmark.git
cd pinmark
pnpm install
pnpm dev
```

`pnpm dev` 会构建各个包并打开快速上手页。页面本身是英文的，标注层跟随浏览器语言。点 **Annotate and send** 标注示例图（或点 **Capture this page** 截取当前页），试着放落点、画框或箭头，打开 **Dev info** 或在导出菜单里试 **Copy JSON**，再点**发送**即可在页面下方查看实际收到的内容。也可以在页面的 **Theme & diagnostics** 区域切换主题，或触发示例控制台警告与 404 请求查看诊断采集效果。**Annotate and copy** 打开同一个标注层，但不传 `onSend`。

`pnpm build` 还会把 npm 包的文件写到 `packages/pinmark/dist`。

## 开发

```bash
pnpm build   # 所有包和 npm 包的打包产物
pnpm test    # 先构建，再跑全部测试
pnpm lint
```

如何参与和如何发版见 [CONTRIBUTING.md](CONTRIBUTING.md)，各版本的变化见 [CHANGELOG.md](CHANGELOG.md)。

## 它是怎么搭起来的

`packages/` 下有五个包放源码，第六个把它们打包发到 npm。

- `packages/core` 负责会话模型、几何计算（含 SVG 与 Canvas 共用的二次贝塞尔箭头与直接操作数学）、脱敏、32 KB 提示词预算、JSON 格式化和插件调度。它不碰 DOM，也没有依赖，两条都由 ESLint 检查。见 [packages/core/README.md](packages/core/README.md)。
- `packages/browser` 负责需要页面才能做的事：DOM 命中与箭头双端元素解析、磁吸目标查找、敏感字段识别、Canvas 2D 图片合成、`getDisplayMedia` 与注入式 `snapdom` 视口截屏、控制台与失败请求诊断采集，以及 IndexedDB 存储。见 [packages/browser/README.md](packages/browser/README.md)（英文）。
- `packages/ui` 负责用户看到的标注层：画布、箭头与直接操作、工具栏、重新截屏条、磁吸悬停高亮、开发信息面板、CSS 变量主题、批注输入框和发送预览，都放在 shadow root 里。
- `packages/plugins-builtin` 负责 13 个可开关的内置插件（`capture`、`enricher`、`storage`、`output`）。绝大多数可以单独开关。
- `packages/sdk` 负责可嵌入的入口：`annotate`、`createAnnotator`、`setTheme` 和默认的一组插件。`packages/pinmark` 自己没有源码，只把上面这些打包成 `@adonis0123/pinmark`。

所有要离开页面的内容都走 core 里的同一个出口。输出插件先生成内容（文字、图文包、图片、multipart 或结构化 JSON），core 统一脱敏并拒绝没有按涂黑区域重画的图片，只有这一步的结果才能交出去。发送预览显示的也是这个结果，所以用户核对的就是实际发出的内容。

`apps/demo` 里是快速上手页，以及给贡献者用的验收页。

## 许可证

[MIT](LICENSE)
