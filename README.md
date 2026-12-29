# pinmark

[简体中文](README.zh-CN.md)

Point at a spot on an image or web page, draw a box or arrow, write what should change, and hand the numbered picture and its structured context to an AI chat or to your own app. pinmark is a vanilla Shadow DOM annotation canvas you embed in a web page: one zero-dependency npm package, or one script tag.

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

Two more sections follow, each a JSON block marked as untrusted data: `Untrusted page data` (the picture, matched DOM elements with selectors, interactive states and styles, and any opt-in diagnostics) and `Environment` (browser, system, window size, page address and title). To keep AI prompts compact, `formatAnnotatedMarkdown` enforces a progressive 32 KB UTF-8 byte budget (`DEFAULT_MAX_MARKDOWN_BYTES = 32_768`, configurable via `maxBytes`): `## User annotations` is never trimmed, while `Untrusted page data` sheds detail in stages (`computedStyles`, secondary matches and props, diagnostic array caps, snippets, extras).

## What it supports

- **Pins, boxes, and arrows (`from -> to`)**: click to drop a pin, drag to draw a box, or switch to the Arrow tool to draw straight or curved arrows. Drag an arrow's midpoint handle to bend (`-50%..50%`, double-click to straighten) or flip its direction; exported coordinates include `from`, `to`, `Δx`, `Δy`, compass `dir`, and optional `bend`, and DOM enrichment resolves both endpoints (`dom` and `toDom`).
- **Direct manipulation**: drag any pin, box, or arrow endpoint directly on the canvas, resize boxes from all four corners, and nudge focused marks with the arrow keys (`0.5%`, or `5%` with `Shift`, coalesced into a single undo step).
- **Zero-dependency page capture & Retake bar**: pass `document` or `{ kind: 'page' }` to `annotate()` to capture the current browser tab via the built-in `page-screenshot-display-media` plugin (`getDisplayMedia`, with ephemeral `CaptureHandle` wrong-tab check, automatic overlay hiding, scrollbar cropping, and live DOM lookup). Open the **Retake** bar to interact with host menus, dropdowns, or tooltips first, then press **Space** to capture immediately, use a **5s delay** countdown, or switch capture engines.
- **Opt-in injected DOM snapshot (`page-screenshot-snapdom`)**: pass a `snapdom`-compatible function via the `snapdom` option at runtime (never bundled by pinmark) for DOM-based viewport capture with blank-render detection, gap hatching on `video`/`webgl`/cross-origin `iframe`, and optional `{ kind: 'page', live: true }` instant live annotation with background HD frame upgrade.
- **Magnetic element snapping**: on viewport/page captures (`magneticSnap`, default `true` on page frames), hovering highlights live DOM elements with tight visible bounds and snaps pins, boxes, and arrow endpoints to element bounds and edge midpoints (`Alt` bypasses for freehand placement).
- **Dev-Info Inspector & opt-in runtime diagnostics**: open **Dev info** from the toolbar to inspect match confidence, stable CSS selectors (filtering generated React/Radix/MUI/Headless UI/Antd/UUID IDs), `testId`, ARIA attributes, interactive states (`disabled`, `checked`, `expanded`, etc.), computed styles, optional dev `sourceLocation` or allowlisted `prodComponentHints`, and correlated diagnostics from opt-in `console-errors` and `failed-requests` enrichers — each field with one-click copy.
- **Structured JSON export**: alongside Markdown (`ai-clipboard-som`), image-edit prompts (`image-edit-prompt`), clean/cropped screenshots (`screenshot-export`), and `webhook-multipart`, the built-in `json-export` plugin (`outputs.json`) copies or downloads redacted `version: 1` JSON directly from the Export menu.
- **CSS variable theming**: pass `theme: 'light' | 'dark' | 'auto'` (default `'light'`) or switch live with `annotator.setTheme(...)`. Override any `--pinmark-*` custom property on `<pinmark-annotator>` to match your host app.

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
      theme: 'auto',
      onSend: ({ text, image }) => console.log(text, image),
    });
}
```

That is the whole integration: no plugins to assemble, and the package has zero runtime dependencies. `text` is Markdown with each comment and its position, `image` is a PNG with the numbered marks, and both are already redacted.

To capture and annotate the current page viewport (with magnetic snapping, Retake bar, and optional runtime diagnostics):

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

Without `onSend` the main button reads **Copy for AI**: it copies the same Markdown, then offers the numbered picture as a second copy, because many chats keep only one of the two when both are pasted at once. For an image editing model there is another built-in output, a prompt with the original picture without numbers: `annotate(photo, { outputs: { send: 'image-edit-prompt' } })`.

Without a build step, use the single file `dist/pinmark.global.js` of the package. Copy it next to your page from `node_modules/@adonis0123/pinmark/dist/`, or load it from a CDN that serves npm packages, such as `https://unpkg.com/@adonis0123/pinmark@0.1.1/dist/pinmark.global.js`. It is a plain script that defines the global `Pinmark`: load it with `<script src>`, not with `import`. Serve the page over `http` (for example `npx serve`). Opened by double click as a `file://` page, the browser does not let any script read the picture, so only the text would be sent.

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

## Bundle size

Zero runtime npm dependencies (`snapdom` is runtime-injected and never bundled). Measured on 2026-12-29 with gzip level 9 (ESM entries minified via Vite 7):

| Entry | Raw | gzip |
| --- | --- | --- |
| `dist/pinmark.global.js` (IIFE) | 347,322 B | 119,028 B (~119 KB) |
| `@adonis0123/pinmark` (ESM, full entry) | 352,153 B | 126,313 B (~126 KB) |
| `@adonis0123/pinmark/custom` (ESM, `createAnnotator` only) | 241,035 B | 85,367 B (~85 KB) |

## What leaves your machine

Nothing, unless you send it. Before anything is copied or sent you see exactly what leaves. Areas you black out (automatic password/card masks or manual blackouts) are removed from every exported picture, and closing with unsent manual redactions prompts before discarding. Annotations stay in memory; local history is kept only if you switch `history: true` on.

DOM text snippets and `aria-label` values are redacted **before** truncation, private containers (`[data-private]`, `[data-sensitive]`, `.rr-mask`, `[contenteditable]`, sensitive fields, and value-echoing `aria-label`s) are skipped, and every text, Markdown, multipart, and structured JSON payload passes through core's single redaction exit (stripping query values, local file paths, emails, tokens, escaped-JSON credentials, and Luhn-verified payment card numbers).

## Run it from source

You need Node 22.18 or later and pnpm.

```bash
git clone https://github.com/Adonis0123/pinmark.git
cd pinmark
pnpm install
pnpm dev
```

`pnpm dev` builds the packages and opens the quick-start page. Press **Annotate and send** on the photo (or **Capture this page** for viewport capture), place pins, boxes, or arrows, open **Dev info** or try **Export → Copy JSON**, and press **Send** to see what your code receives. Use the page's **Theme & diagnostics** bar to test `setTheme()` and opt-in `console-errors` / `failed-requests` capture. **Annotate and copy** opens the same layer without `onSend`.

`pnpm build` also writes the files of the npm package to `packages/pinmark/dist`.

## Develop

```bash
pnpm build   # all packages and the npm bundle
pnpm test    # build, then every test
pnpm lint
```

How to contribute and how a release is made: [CONTRIBUTING.md](CONTRIBUTING.md). Changes per version: [CHANGELOG.md](CHANGELOG.md).

## How it is built

Five packages under `packages/` hold the source, and a sixth bundles them for npm.

- `packages/core` owns the session model, geometry (including shared quadratic Bézier arrow math and direct-manipulation helpers), redaction, 32 KB prompt budgeting, JSON formatting, and plugin scheduling. It has no DOM access and no dependencies; ESLint enforces both. See [packages/core/README.md](packages/core/README.md).
- `packages/browser` owns what needs a page: DOM hit testing and arrow-end resolution, magnetic target lookup, privacy field detection, Canvas 2D compositing, `getDisplayMedia` and injected `snapdom` viewport capture, console/request diagnostic collectors, and the IndexedDB store. See [packages/browser/README.md](packages/browser/README.md).
- `packages/ui` owns the layer people see: the canvas, arrows and direct manipulation, toolbar, Retake bar, magnetic hover highlight, Dev-Info Inspector, CSS-variable themes, note editor, and send preview, all inside a shadow root.
- `packages/plugins-builtin` owns the 13 configurable built-in plugins (`capture`, `enricher`, `storage`, `output`). Nearly all of them can be switched on or off one by one.
- `packages/sdk` owns the embeddable entry: `annotate`, `createAnnotator`, `setTheme`, and the default set of plugins. `packages/pinmark` has no source of its own and bundles all of it into `@adonis0123/pinmark`.

Everything that leaves goes through one exit in core. An output formats its payload (text, bundle, image, multipart, or structured JSON), core redacts the data and rejects any picture that was not redrawn with the blacked-out areas, and only that result can be delivered. The send preview shows the same result, so what people check is what leaves.

`apps/demo` holds the quick start and, for contributors, the acceptance page.

## License

[MIT](LICENSE)
