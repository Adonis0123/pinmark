# Changelog

Changes that users of the npm package can notice. Versions follow
[Semantic Versioning](https://semver.org/). Before 1.0, a minor version may change the API.

## Unreleased

### Removed

- The plugin host `'extension'`, which only the removed Chrome extension used. `supports` now accepts
  `'sdk'` alone: a custom plugin that lists `'extension'` no longer compiles and is rejected with a
  `PluginError` when it is registered. Change it to `supports: ['sdk']`.

## 0.1.1 - 2026-12-25

The code of the npm package is the same as in 0.1.0; its README no longer points to the extension.

### Removed

- The Chrome extension. It was never listed on the Chrome Web Store and had to be loaded by hand.
  The zip of release 0.1.0 stays where it is and gets no updates. The npm package is unchanged.

## 0.1.0 - 2026-12-25

First release.

### npm package `@adonis0123/pinmark`

- `annotate(target, options)` opens an annotation canvas on an image, canvas, video frame or image
  file. People click a spot or draw a box and write what should change.
- `onSend` receives Markdown with every comment and its position, a PNG with the numbered marks, and
  the reference images people attached. People see the same content in a preview before it leaves.
- Areas that people black out are removed from every exported picture, and query values are removed
  from URLs.
- Without `onSend`, the button copies the same Markdown for an AI chat and then offers the numbered
  picture. `outputs: { send: 'image-edit-prompt' }` gives an image editing prompt with the original
  picture instead.
- `createAnnotator()` gives an annotator that opens more than once. `history: true` keeps unsent
  annotations in the browser for 24 hours.
- Each built-in plugin can be switched off or configured. `@adonis0123/pinmark/custom` starts
  without any of them.
- The interface speaks English and Chinese.
- One file, `dist/pinmark.global.js`, works from a `<script>` tag as `Pinmark`.
- ESM with types. No dependencies.

### Chrome extension (pre-release, installed from the zip of the GitHub release)

- Annotates a screenshot of the visible part of any `http` or `https` page: from the toolbar icon,
  with `Alt+Shift+P` or from the context menu.
- Copies the text and the numbered picture for an AI chat. Password fields are blacked out.
- A practice page opens after installing.
- Not on the Chrome Web Store, and it does not update on its own.
- Checked by automated tests only: this zip has not yet been tried by hand in a real Chrome.
