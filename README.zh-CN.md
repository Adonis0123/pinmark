# pinmark

[English](README.md)

在图片或网页上点一个位置，写下要改什么，再把带编号的图和文字交给 AI 对话，或交给你自己的应用。pinmark 是一个标注画布，有两种用法：嵌进网页的 SDK，和能在任意网页上用的 Chrome 扩展。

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

后面还有两节，各是一段标明“不可信数据”的 JSON：`Untrusted page data`（图片信息，以及能读到时每个标记下面的页面元素）和 `Environment`（浏览器、系统、窗口大小、页面地址和标题）。各节的标题是英文，界面用中文时也一样。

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
      onSend: ({ text, image }) => console.log(text, image),
    });
}
```

接入只有这一段，不用自己拼装插件，这个包也没有任何依赖。`text` 是 Markdown，含每条批注和它的位置；`image` 是带编号的 PNG；两者都已脱敏。

不传 `onSend` 时，主按钮是**复制给 AI**：先复制同一份 Markdown，再让用户单独复制带编号的图，因为图文一起粘贴时，很多 AI 对话只会留下其中一样。要交给修图模型，可以换成另一个内置输出，它给出修图提示词和不带编号的原图：`annotate(photo, { outputs: { send: 'image-edit-prompt' } })`。

不想用构建工具，可以用包里的单个文件 `dist/pinmark.global.js`。从 `node_modules/@adonis0123/pinmark/dist/` 把它拷到页面旁边，或从提供 npm 包的 CDN 加载，例如 `https://unpkg.com/@adonis0123/pinmark@0.1.0/dist/pinmark.global.js`。它是普通脚本，会定义全局变量 `Pinmark`：用 `<script src>` 加载，不能 `import`。页面要用 `http` 方式打开（例如 `npx serve`）。双击以 `file://` 打开时，浏览器不允许脚本读取图片，发出去的就只有文字。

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

## 在任意网页上用（Chrome 扩展）

扩展目前是预发布版本，没有上架 Chrome 应用商店：需要自己下载 zip 文件并加载，它也不会自动更新。0.1.0 的 zip 只经过自动化测试，还没有在真实的 Chrome 里手动试过，可能有毛病，遇到问题请反馈。

1. 从 [Releases 页面](https://github.com/Adonis0123/pinmark/releases)下载 `pinmark-extension-0.1.0.zip`，解压到一个单独的目录。
2. 打开 `chrome://extensions`，打开**开发者模式**，点**加载已解压的扩展程序**，选这个目录（里面有 `manifest.json`）。
3. 会自动打开一个练习页，先在示例图上标一次。
4. 在任意 `http` 或 `https` 页面，点 pinmark 图标（可能收在拼图菜单里，建议固定），或按 `Alt+Shift+P`，或用右键菜单。
5. 点一个位置，输入，按回车，再点**复制给 AI**，核对预览后点**复制**。把文字粘贴到 AI 对话里，回到页面点**复制图片**，再粘贴一次。

按钮名称跟随浏览器语言：中文浏览器显示上面这些，其他语言显示 **Copy for AI**、**Copy** 和 **Copy image**。

截图只包含页面当前可见的部分。`chrome://` 这类浏览器内置页面不能标注，扩展会在你尝试时说明。

要换新版本，下载新的 zip，替换原来的目录，再到 `chrome://extensions` 点 pinmark 的重新加载按钮。

## 什么会离开你的电脑

不发送就什么都不会离开。复制或发送前，你能看到将要发出的全部内容。你涂黑的区域会从所有导出的图片里去掉，扩展截图里的密码框会自动涂黑。批注只存在内存里。只有 SDK 能保存历史记录，而且要你主动打开。

## 从源码运行

需要 Node 22.18 及以上和 pnpm。

```bash
git clone https://github.com/Adonis0123/pinmark.git
cd pinmark
pnpm install
pnpm dev
```

`pnpm dev` 会构建各个包并打开快速上手页。页面本身是英文的，标注层跟随浏览器语言。点页面上的 **Annotate and send**，在图上点一下，输入批注后按回车。接着点**发送**，看一眼预览，再点**确认发送**。页面会显示你的代码将收到什么。**Annotate and copy** 打开同一个标注层，但不传 `onSend`。

`pnpm build` 还会把扩展写到 `apps/extension/build/pinmark-extension`，这个目录可以直接用**加载已解压的扩展程序**加载；npm 包的文件写到 `packages/pinmark/dist`。

## 开发

```bash
pnpm build   # 所有包、扩展和 npm 包的打包产物
pnpm test    # 先构建，再跑全部测试
pnpm lint
```

如何参与和如何发版见 [CONTRIBUTING.md](CONTRIBUTING.md)，各版本的变化见 [CHANGELOG.md](CHANGELOG.md)。

## 它是怎么搭起来的

`packages/` 下有五个包放源码，第六个把它们打包发到 npm。

- `packages/core` 负责会话模型、几何计算、脱敏和插件调度。它不碰 DOM，也没有依赖，两条都由 ESLint 检查。
- `packages/browser` 负责需要页面才能做的事：找出标记下面的元素、找出要涂黑的输入框、绘制图片，以及 IndexedDB 存储。
- `packages/ui` 负责用户看到的标注层：画布、工具栏、批注输入框和发送预览，都放在 shadow root 里。
- `packages/plugins-builtin` 负责内置插件。插件分四种：`capture` 把目标变成图片，`enricher` 补充页面信息，`storage` 保存草稿和历史，`output` 负责生成内容并交出去。绝大多数可以单独关掉。
- `packages/sdk` 负责可嵌入的入口：`annotate`、`createAnnotator` 和默认的一组插件。`packages/pinmark` 自己没有源码，只把上面这些打包成 `@adonis0123/pinmark`。

所有要离开页面的内容都走 core 里的同一个出口。输出插件先生成内容，core 给文字脱敏（URL 里的查询值、本机文件路径），并拒绝没有按涂黑区域重画的图片，只有这一步的结果才能交出去。发送预览显示的也是这个结果，所以用户核对的就是实际发出的内容。

`apps/extension` 是 Chrome MV3 扩展，它把同一个标注层放在当前标签页的截图上。`apps/demo` 里是快速上手页，以及给贡献者用的验收页。

## 许可证

[MIT](LICENSE)
