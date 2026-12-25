# pinmark

[简体中文](README.zh-CN.md)

Point at a spot on an image or a web page, write what should change, and hand the numbered picture and its text to an AI chat or to your own app. pinmark is one annotation canvas with two hosts: an SDK you embed in a web page, and a Chrome extension that works on any page.

![The pinmark layer on a picture of a living room: two numbered marks, and a third note being written](docs/images/annotate-en.png)

With the third note entered, this is the start of the text it hands over, next to the numbered picture:

```markdown
## User annotations

Coordinates are percentages of the full image, measured from the top left.

1. (x: 82%, y: 28%) Make the lamp light warmer
2. (x: 54.5%, y: 27%) Hang this picture a little lower
3. (x: 34%, y: 62%) Swap this pillow for a dark green one

…
```

Two more sections follow, each a JSON block marked as untrusted data: `Untrusted page data` (the picture and, where it can be read, the page element under each mark) and `Environment` (browser, system, window size, page address and title).

## Use it in your page (SDK)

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

That is the whole integration: no plugins to assemble, and the package has no dependencies. `text` is Markdown with each comment and its position, `image` is a PNG with the numbered marks, and both are already redacted.

Without `onSend` the main button reads **Copy for AI**: it copies the same Markdown, then offers the numbered picture as a second copy, because many chats keep only one of the two when both are pasted at once. For an image editing model there is another built-in output, a prompt with the original picture without numbers: `annotate(photo, { outputs: { send: 'image-edit-prompt' } })`.

Without a build step, use the single file `dist/pinmark.global.js` of the package. Copy it next to your page from `node_modules/@adonis0123/pinmark/dist/`, or load it from a CDN that serves npm packages, such as `https://unpkg.com/@adonis0123/pinmark@0.1.0/dist/pinmark.global.js`. It is a plain script that defines the global `Pinmark`: load it with `<script src>`, not with `import`. Serve the page over `http` (for example `npx serve`). Opened by double click as a `file://` page, the browser does not let any script read the picture, so only the text would be sent.

```html
<img id="photo" src="photo.png" alt="" />
<button id="annotate" type="button">Annotate</button>

<script src="pinmark.global.js"></script>
<script>
  document.querySelector('#annotate').onclick = () =>
    Pinmark.annotate(document.querySelector('#photo'));
</script>
```

Options, what `onSend` receives, switching built-in plugins off and writing your own are in [packages/sdk/README.md](packages/sdk/README.md). The runnable example is [apps/demo/index.html](apps/demo/index.html) with [apps/demo/src/quickstart.ts](apps/demo/src/quickstart.ts).

## Use it on any web page (Chrome extension)

The extension is a pre-release. It is not on the Chrome Web Store: you download a zip file and load it yourself, and it does not update on its own. The 0.1.0 zip is checked by automated tests only: it has not yet been tried by hand in a real Chrome, so expect rough edges and please report what you hit.

1. Download `pinmark-extension-0.1.0.zip` from the [Releases page](https://github.com/Adonis0123/pinmark/releases) and unzip it into a folder of its own.
2. Open `chrome://extensions`, switch on **Developer mode**, click **Load unpacked** and pick that folder (the one that holds `manifest.json`).
3. A practice page opens. Annotate the sample picture there once.
4. On any `http` or `https` page, click the pinmark icon (it may sit behind the puzzle-piece menu; pin it), or press `Alt+Shift+P`, or use the context menu.
5. Click a spot, type, press Enter, then **Copy for AI** and, after a look at the preview, **Copy**. Paste the text into your AI chat, come back, press **Copy image** and paste that too.

The buttons follow the language of the browser: a Chinese browser shows **复制给 AI**, **复制** and **复制图片**.

The screenshot is of the visible part of the page only. Browser pages such as `chrome://` cannot be annotated; the extension says so when you try.

For a newer version, download its zip, replace the folder and press the reload button of pinmark on `chrome://extensions`.

## What leaves your machine

Nothing, unless you send it. Before anything is copied or sent you see exactly what leaves. Areas you black out are removed from every exported picture, and in the extension password fields are blacked out for you. Annotations stay in memory. Only the SDK can keep a history, and only if you switch it on.

## Run it from source

You need Node 22.18 or later and pnpm.

```bash
git clone https://github.com/Adonis0123/pinmark.git
cd pinmark
pnpm install
pnpm dev
```

`pnpm dev` builds the packages and opens the quick-start page. Press **Annotate and send**, click the picture, type a comment and press Enter. Then press **Send**, check the preview and press **Send now**. The page shows what your code would receive. **Annotate and copy** opens the same layer without `onSend`.

`pnpm build` also writes the extension to `apps/extension/build/pinmark-extension`, which **Load unpacked** accepts as it is, and the files of the npm package to `packages/pinmark/dist`.

## Develop

```bash
pnpm build   # all packages, the extension and the npm bundle
pnpm test    # build, then every test
pnpm lint
```

How to contribute and how a release is made: [CONTRIBUTING.md](CONTRIBUTING.md). Changes per version: [CHANGELOG.md](CHANGELOG.md).

## How it is built

Five packages under `packages/` hold the source, and a sixth bundles them for npm.

- `packages/core` owns the session model, geometry, redaction and the scheduling of plugins. It has no DOM access and no dependencies; ESLint enforces both.
- `packages/browser` owns what needs a page: naming the element under a mark, finding fields to black out, drawing the pictures and the IndexedDB store.
- `packages/ui` owns the layer people see: the canvas, the toolbar, the note editor and the send preview, all inside a shadow root.
- `packages/plugins-builtin` owns the built-in plugins. A plugin is one of four kinds: `capture` turns a target into a picture, `enricher` adds facts about the page, `storage` keeps drafts and history, `output` formats and delivers. Nearly all of them can be switched off one by one.
- `packages/sdk` owns the embeddable entry: `annotate`, `createAnnotator` and the default set of plugins. `packages/pinmark` has no source of its own and bundles all of it into `@adonis0123/pinmark`.

Everything that leaves goes through one exit in core. An output formats its payload, core redacts the text (query values in URLs, local file paths) and rejects any picture that was not redrawn with the blacked-out areas, and only that result can be delivered. The send preview shows the same result, so what people check is what leaves.

`apps/extension` is the Chrome MV3 extension: it mounts the same layer on a screenshot of the tab. `apps/demo` holds the quick start and, for contributors, the acceptance page.

## License

[MIT](LICENSE)
