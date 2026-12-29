# @adonis0123/pinmark

Lets people point at an image, write comments on it and send the result to your page.
Source and changelog: [repository](https://github.com/Adonis0123/pinmark#readme).

## Quick start

```bash
npm install @adonis0123/pinmark
```

The package is ESM, ships its types and has no dependencies.

```ts
import { annotate } from '@adonis0123/pinmark';

const photo = document.querySelector<HTMLImageElement>('#photo');
const button = document.querySelector<HTMLButtonElement>('#annotate');

if (photo && button) {
  button.onclick = () =>
    annotate(photo, {
      onSend: ({ text, image }) => console.log(text, image),
    });
}
```

Or without a build step, with the file `dist/pinmark.global.js` of the package. Copy it next to your
page, or load it from a CDN that serves npm packages, such as
`https://unpkg.com/@adonis0123/pinmark@0.1.1/dist/pinmark.global.js`. It is a plain script that defines
the global `Pinmark`: load it with `<script src>`, not with `import`.

```html
<img id="photo" src="photo.png" alt="" />
<button id="annotate" type="button">Annotate</button>

<script src="pinmark.global.js"></script>
<script>
  const photo = document.querySelector('#photo');
  document.querySelector('#annotate').onclick = () =>
    Pinmark.annotate(photo, {
      onSend: ({ text, image }) => console.log(text, image),
    });
</script>
```

Without `onSend`, the button reads "Copy for AI". It copies the same Markdown for an AI chat and then
offers the numbered picture as a second copy, because many chats keep only one of the two when both
are pasted at once. For an image editing model, choose the prompt that goes with the original picture
without numbers: `annotate(photo, { outputs: { send: 'image-edit-prompt' } })`.

A runnable page is
[apps/demo/index.html](https://github.com/Adonis0123/pinmark/blob/main/apps/demo/index.html)
in the repository.

## `annotate(target, options?)`

Opens the annotator and cleans up after itself. The promise resolves with `'sent'` or `'dismissed'`
once it is closed. Unsent annotations are not kept after that, so the user is asked before leaving
them. A second call for the same element, `Blob` or `File` returns the promise of the first one while
that is open.

`target` is one of:

- an `<img>`, `<canvas>` or `<video>` element (a video gives its current frame)
- a `Blob` or `File` that holds an image
- `{ element, blob }`, when the page shows an image and also has its original file
- `document` or `{ kind: 'page', engine?: 'display-media' | 'snapdom', document?: Document, live?: boolean }` to capture and annotate the current browser viewport (with Retake bar support for deferred capture of menus/tooltips)

For anything else, the user sees that it cannot be annotated and `onError` gets the reason.

## What `onSend` receives

| Field | Type | Content |
| --- | --- | --- |
| `text` | `string` | Markdown: each comment with its position in percent, then data about the image, page and browser in a block marked as untrusted. |
| `image` | `Blob \| null` | PNG with the numbered marks. `null` only when its pixels cannot be had: the site of the image does not allow reading them (no CORS headers), or no longer has the file. Other failures are shown to the user, who can try again. |
| `attachments` | `{ filename, blob }[]` | Reference images the user added to comments. `text` refers to them by `filename`. Empty without any. |

The user sees the same content in a preview first. It is already redacted: areas the user blacked out
are black in `image`, and query values in URLs are removed.

You can return a promise. The annotator shows "Sending…" until it settles. If it rejects, the user
sees the message of the error, keeps the annotations and can try again. `onSend` never runs twice at a
time. Pass `signal` on, so that nothing arrives when the user leaves before it is done:

```ts
annotate(photo, {
  onSend: async ({ text, image }, { signal }) => {
    const body = new FormData();
    body.append('text', text);
    if (image) body.append('image', image, 'annotated.png');
    const response = await fetch('/feedback', { method: 'POST', body, signal });
    if (!response.ok) throw new Error(`The server answered ${response.status}`);
  },
});
```

The preview also lets the user pick another output, such as the clipboard. `onSend` is not called
then, so `'sent'` alone does not mean that your function ran. The clipboard takes the text first and
then offers the picture, which the user copies as a second copy or downloads. The promise resolves
with `'sent'` after either of the two: a user who copies the text and leaves without the picture keeps
the annotations and gets `'dismissed'`.

## Options

All of them are optional, for `annotate` and for `createAnnotator`.

| Option | Default | Purpose |
| --- | --- | --- |
| `onSend(result, { signal })` | none | Receives what the user sent, see above. |
| `onClose(reason)` | none | `'sent'` or `'dismissed'`, when the user closes the annotator. `'sent'` means that every comment has left, and the picture too unless it cannot be had. |
| `onError(error)` | `console.error` | The image could not be opened. The user already sees a message. |
| `onWarning(error)` | none | Problems that do not stop the user. |
| `onActiveChange(active)` | none | Pause your own keyboard shortcuts while the annotator is open. |
| `onSessionChange(session)` | none | Runs after every edit. The session is not redacted: use `onSend` for anything that leaves the page. |
| `layout` | `'fullscreen'` | `'inline'` puts the marks on the element inside the page. |
| `theme` | `'light'` | `'light'`, `'dark'`, or `'auto'` (follows `prefers-color-scheme`). Palette tokens can also be overridden with `--pinmark-*` CSS custom properties. |
| `language` | `'auto'` | `'en'` or `'zh'` for a fixed language, see below. |
| `container` | topmost dialog, else `body` | Where the layer is attached. |
| `snapdom` | none | Runtime-injected DOM snapshot function (for example from `@zumer/snapdom`) for `page-screenshot-snapdom`. Never bundled by Pinmark. Passing it enables `page-screenshot-snapdom` unless disabled in `builtins`. |
| `magneticSnap` | `true` on page frames, `false` on media | Highlights live DOM elements on hover and snaps pins/boxes/arrows to element bounds and edge midpoints (`Alt` bypasses). |
| `history` | `false` | `true` stores annotations and their image in IndexedDB, so that unsent ones come back after a reload. See below. |
| `confirmClose` | when they would be lost | Asks before closing with annotations that were neither sent nor exported. |
| `scopeKey` | address of the image | Names the picture that unsent annotations belong to, see below. |
| `openOnPaste` | `false` | Opens an image pasted anywhere on the page. Only for `createAnnotator`. |
| `attachmentLimits` | 4 per comment, 10 MiB each | Limits for reference images. |
| `redactionRules` | strict | For example query parameters to keep in URLs. |
| `environment` | browser, system, page | Facts added to `text`: an object, or a function read on each opening. |
| `enricherTimeoutMs` | `3000` | Longest wait for data about the element under a mark. |
| `builtins` | see below | Switches single built-in plugins on or off, or configures them. |
| `outputs` | `send`: `onSend`, else `ai-clipboard-som`, else the first output | Plugin ids behind the main button and the export menu (`send`, `text`, `annotated`, `screenshot`, `json`). |
| `plugins`, `compositor` | built in | `plugins` replaces all built-in plugins, `compositor` the image drawing. |

### Language

The annotator speaks English and Chinese. With `language: 'auto'`, the default, it is Chinese in a
Chinese browser and English in any other. Set `'en'` or `'zh'` to match a page that has one language.
The choice is made when the annotator opens and covers buttons, messages, screen reader names and the
built-in outputs. What you receive in `text` stays the same in both. Your own output plugin can give its
name in both languages as `labels: { en, zh }`, and an error it throws can carry `wordings: { en, zh }`;
without them the layer shows `label` and `message` as they are.

### When unsent annotations come back

They come back when the same picture is opened again: with one `createAnnotator()` until `destroy()`,
with `history: true` also after a reload. The picture is recognized by its full address. When that has
changed, nothing comes back. Data collected by a plugin that you have switched off since is left out,
and the facts in `environment` are read anew.

Without a stable address nothing can come back, and the user is asked before closing. This applies to
a `<canvas>`, a `Blob` or `File`, a `<video>`, and an image with a query on a page without HTTPS. Set
`scopeKey` to a name of your own, such as `product-42`, for a canvas, a file, or an image whose address
changes with every load, for example a signed URL. The address is not compared then, only the size. Use a different name for every picture:
one `createAnnotator()` has one `scopeKey`, so pictures of the same size would share their marks.

One open annotator owns the stored annotations of a picture. While it is open, or still writing after
it was closed, a second one, also in another tab, opens the same picture without them, says so, and
saves nothing. This needs [Web Locks](https://developer.mozilla.org/docs/Web/API/Web_Locks_API). On a
page without them, such as plain HTTP, `history: true` neither restores nor saves anything, and the
user is told. Annotations in memory are not affected.

With your own `plugins`, `annotate` always asks. Set `confirmClose: false` if your storage outlives the
call.

### What `history` stores

The annotations, the image, reference images, and what the plugins collected: the element under a mark,
browser and system, page title and address. Of the address of the image and of the page, only origin
and path are stored as text. Query and fragment of the image become a SHA-256 digest, those of the page
and any user name are left out. This also applies to your own storage plugins. Text that the user typed
or that is visible on the page is stored as it is, including any URL in it.

Your own enricher's `extras` come back while that enricher is still there, and `dom` data while an
enricher that declares the capability `read:dom` is. Component and source file come back only while
`sourceLocation` is set in `builtins`. A `cropAsset` never comes back, because it may show an older
version of the picture.

Areas that the user hid are painted over before every write. When a picture with a newly hidden area
cannot be stored, the older stored one is deleted.

### How long `history` keeps data

Records expire 24 hours after the last change and are not shown any more. They are deleted from the
disk the next time an annotator with `history: true` opens or saves on your site, so they can stay
longer when the user does not come back. To delete everything at once, for example after turning
`history` off, call `indexedDB.deleteDatabase('pinmark-history')`.

## Built-in plugins

Every part is a plugin that you can switch on its own. The others keep their defaults:

```ts
annotate(photo, {
  onSend,
  builtins: {
    'env-context': { enabled: false },
    'webhook-multipart': { enabled: true, config: { url: 'https://example.com/hook' } },
  },
});
```

| Id | What it does | Default | `config` |
| --- | --- | --- | --- |
| `media-element` | Opens images, canvases, videos and files. | on | |
| `page-screenshot-display-media` | Captures the current browser tab viewport via `getDisplayMedia` with live DOM lookup and retake support. | on | |
| `page-screenshot-snapdom` | Captures the viewport via a runtime-injected `snapdom` function (supports `live: true` instant annotation with background frame upgrade). | off (auto-on when `snapdom` is passed) | |
| `dom-hybrid-enricher` | Adds the element under a mark (and both ends of an arrow) to `text`: selector, visible text, interactive state, styles. | on | `sourceLocation` (`false`): dev component/file path; `prodComponentHints` (`false`): allowlisted prod React hints |
| `env-context` | Adds browser, system, language, window size, page address and title to `text`. | on | |
| `console-errors` | Captures recent `console.error`/`warn` and uncaught page errors while open and correlates them to annotations. | off | `windowMs` (`30000`), `maxEntries` (`10`) |
| `failed-requests` | Captures recent failed `fetch`/XHR requests (`status >= 400` or network error) while open and correlates them to annotations. | off | `windowMs` (`30000`), `maxEntries` (`10`) |
| `indexeddb-history` | Keeps annotations after a reload. Same as `history`. | off | |
| `image-edit-prompt` | Output: copies an image editing prompt that goes with the original picture, without numbers. Chosen with `outputs: { send: 'image-edit-prompt' }` or in the preview. | on | |
| `ai-clipboard-som` | Output: numbered image and Markdown for an AI chat. The usual one without `onSend`, and used by the export menu. | on | `action`: `'copy-text'` (default), `'copy-png'` or `'download'` |
| `screenshot-export` | Output: the picture alone or a selected area. Used by the export menu. | on | `action`: `'copy-png'` (default) or `'download'` |
| `json-export` | Output: redacted structured JSON (`version: 1`) for copy or download. Used by the export menu (`outputs.json`). | on | `action`: `'copy-json'` (default) or `'download'` |
| `webhook-multipart` | Output: posts everything to an address. | off | `url` (required), `includeCleanImage` (`true`), `includeCrops` (`true`), `timeoutSeconds` (`30`) |

- A plugin that is off does not run. Its code is still part of the bundle, see [Size](#size).
- An unknown id or an invalid setting throws, so that a typing error cannot leave something on.
- When `history` and the `enabled` of `indexeddb-history` disagree, `builtins` wins.
- `environment` is added even when `env-context` is off, because you passed it yourself.
- With your own `plugins`, `builtins` is only checked, not used.
- One more plugin, `memory-only`, keeps annotations until `destroy()` and cannot be switched off.

## `createAnnotator(options?)`

For an annotator that opens more than once.

```ts
const annotator = createAnnotator({ onSend, theme: 'auto' });

await annotator.open(photo); // resolves when the annotator is ready, not when it is closed
annotator.setTheme('dark'); // switches theme live and for future openings
annotator.isActive();
await annotator.close(); // the layer is gone at once, the promise waits for the last write
await annotator.destroy();
```

Only one annotator can cover the page. While one is open in the `'fullscreen'` layout, `open` and
`annotate` reject for any other picture, also in the `'inline'` layout, and the open one stays as it is.
Calling `annotate` again for the same picture returns the promise of the first call. Several `'inline'`
annotators can be open next to each other.

## Choosing every plugin yourself

`@adonis0123/pinmark/custom` has the same `createAnnotator`, but `plugins` is required and unused
built-in plugins are tree-shaken out of your bundle. You can still opt in to individual factories
(`createDisplayMediaCapture`, `createSnapdomCapture`, `createConsoleErrorsEnricher`,
`createFailedRequestsEnricher`, `createJsonExport`, `formatSessionJson`). `open` accepts whatever
your capture plugins accept, and `onSend` works as above.

```ts
import { createAnnotator } from '@adonis0123/pinmark/custom';

const annotator = createAnnotator({
  plugins: [myCapture, myOutput],
  outputs: { send: 'my-output' }, // the `id` of myOutput; left out, the first output is used
  compositor: myCompositor,
});
```

Without a storage plugin the user is asked before closing with unsent annotations. When your compositor
may not read the pixels of an image, reject with a `SecurityError`: `onSend` then gets the text alone.

A storage plugin should set `storeName`, the name of the data it reaches. Plugins with the same name
never use one draft at the same time. The default is the plugin `id`. `null` means that only this very
object reaches the data, as with memory.

To start from the built-in set, spread `createBrowserSetup()` of `@adonis0123/pinmark` and change what
you need. That import brings the built-in plugins into your bundle.

### When your own output has sent everything

`'sent'` is reported, and stored annotations are cleared, only when what the `deliver` of your output
receives holds all of it. Otherwise the user is told what stayed and keeps the annotations.

- **Comments.** Each one in one of two forms. These are also the only two that redaction leaves as the
  user wrote them.
  - As its line, from the start of a line to the end of one: `1. (x: 83%, y: 84.9%) comment`. It
    counts in `text` and in any text inside the `metadata` of a `multipart` payload or the `data` of
    a `json` payload. `helpers.text.formatAnnotatedMarkdown` and `formatImageEditPrompt` write these
    lines, and `formatItemLine` of this package makes a single one.
  - In the `metadata` of a `multipart` payload or the `data` of a `json` payload, as a `comment`
    field beside the `seq` of its annotation: `{ seq: 1, comment: 'Make it warmer' }`.

  A line that is reworded, shortened, indented or ended with `\r\n` counts as missing. So does a
  `comment` field that is not exactly the comment, or one under another name.
- **Reference images.** Each one with its `assetId`, in `attachments` or `files`.
- **The picture.** When your output sends text alone although the picture can be read, and the export
  menu has it (a `screenshot-export` or `ai-clipboard-som` output is there), the user is sent to that
  menu and the session counts as sent once the picture has left there. Without such an export, or
  when `imageProblem()` of your output says why there is no picture, the text alone is enough.

## Size

Minified JavaScript that the browser has to load, all dependencies included. For the two ESM imports
this is measured with Vite 7 (tree-shaken, `esbuild` minify) and gzip at level 9. Measured on
2026-12-29.

| Entry | Raw | gzip |
| --- | --- | --- |
| `@adonis0123/pinmark` (all exports) | 352,153 B | 126,313 B |
| `@adonis0123/pinmark/custom` (`createAnnotator`, no built-in plugins) | 241,035 B | 85,367 B |
| `dist/pinmark.global.js` | 347,322 B | 119,028 B |

Creating an annotator makes no request and opens no database. That starts with opening an image or page.
