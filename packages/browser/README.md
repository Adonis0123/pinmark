# @ua/browser

Browser kernel of pinmark: names the page element under an annotation (including both ends of an
arrow), resolves magnetic hover targets, finds areas that must be blacked out, composes annotated
images, captures browser viewports, collects runtime diagnostics, and stores sessions in IndexedDB.

## DOM resolution, selectors & interactive state

- `resolveDomAt` resolves a pin, box, or arrow start point; `resolveArrowEnds` resolves both
  `fromPct` (`dom`) and `toPct` (`toDom`) for `ArrowShape`.
- `@medv/finder` is configured with `isGeneratedId` to ignore unstable framework-generated IDs
  (React `:r0:` / `«r`, Radix, MUI, Headless UI, Antd `rc_*`, UUIDs, and long hex/random suffixes).
- `readInteractiveState` reports native and ARIA states (`disabled`, `checked`, `expanded`,
  `selected`, `pressed`, `invalid`, `required`, `readonly`), omitting empty objects.
- `ElementReader` collects up to `RAW_TEXT_LIMIT` (512) raw characters and runs `@ua/core`'s
  `redactText` **before** truncating to `MAX_TEXT` (120) or `MAX_ATTRIBUTE`, setting
  `textTruncated: true` when shortened. For `<input>`, `<textarea>`, and `[contenteditable]`,
  `aria-label` values that echo the current user input are suppressed.

### What `confidence` promises

`resolveDomAt` returns `high` only when the element, or a part of it, is what a person sees at that
point, and it is unchanged since the snapshot. Plain hit testing cannot tell: it leaves out
`pointer-events: none` and inert elements. So the paint order is read while a constructed style sheet
makes everything hittable for a moment. No page node is changed.

The answer is `low`, with both candidates in `matches`, when

- the topmost visible layer is not what a click would hit. The visible layer comes first. An icon or
  a label inside a button, link or similar control counts as the control;
- something visible at the point cannot be put in order: inert elements, an inline
  `pointer-events: none !important`, a popover outside the open modal dialog;
- the element is on top only through something without a readable position: `::before`, `::after`,
  `::backdrop` or a closed shadow root. Text of pseudo-elements never appears in `textSnippet`;
- another layer covers the winner at one of the five sample points of a box.

A layer counts as visible if it has a background, border, text, picture or pseudo-element at the
point. Empty containers, such as the full-page host of a toast library, are looked through. A picture
or canvas counts as visible over its whole box, as its transparent pixels cannot be examined.

### What counts as hidden text

Not in `textSnippet`: `display: none`, `visibility`, `opacity: 0`, `filter: opacity(0)`,
`content-visibility: hidden`, closed `<details>`, clip shapes that are empty at any size
(`inset(50%)`, `circle(0)`, `clip: rect(0 0 0 0)`), a scale of zero, clipped boxes of at most one
pixel, transparent letters without a background showing through, `font-size: 0`, and text moved off
the page by `text-indent` or `position`.

Still counted as visible, because the answer would be a guess: opacity or size close to zero, text in
the colour of its background, masks, clip shapes in pixels or paths, and text behind other elements.

## Areas for privacy

`isSensitiveField` and `isPrivateElement` classify elements whose text must never be scraped or
whose region must be blacked out. Private elements include `[data-private]`, `[data-sensitive]`,
`.rr-mask`, and sensitive inputs; `[contenteditable]` regions are also skipped when reading static
text snippets.

`prepareDomSnapshot` and `recheckSnapshot` return two lists in percent of the viewport:

- `sensitiveRects`: password fields, payment card fields (by `autocomplete`, usual `name` / `id`, or
  `inputmode="numeric"` with a `maxlength` of 16 to 19), `[data-private]`, `[data-sensitive]`,
  `.rr-mask`, and cross-origin frames. Black them out. The value of a field is never read.
- `uninspectableRects`: custom elements that show something their own children do not explain, which
  points to a closed shadow root. Nobody can search it, so ask the user to check the area.

Not covered by either list: a closed shadow root that shows all children of its host in slots next to
content of its own, one whose host has no size, and one on a built-in element such as `<div>`.

## Magnetic snapping & source hints

- `findMagneticTarget(point, options?)` and `seenBoxOf(element)` hit-test the live page (ignoring
  `<pinmark-annotator>` via `ignoreHost`), compute tight visible text-range bounds for inline text,
  and return `{ element, rect, tagName, label, edgeMidpoints }` (top, right, bottom, left midpoints)
  for live hover highlights and edge-midpoint arrow snapping.
- `readElementSource(element, { allowProdReact? })` reads dev source locations (React, Vue, Svelte)
  and, only when `allowProdReact: true` is opted in, walks production React fibers for readable
  component names plus sanitized `propKeys` (max 16) and strictly allowlisted primitive `safeProps`
  (`SAFE_PROP_ALLOWLIST`), verified again by `sanitizeElementSource`.

## Image compositing

`layoutMarks` and `createImageCompositor` draw blackout masks first, then numbered pins, boxes, and
quadratic Bézier arrows computed with `@ua/core`'s `arrowQuadraticPoints` (white halo + `#2563EB`
stroke) for 1:1 visual parity with `@ua/ui`'s SVG layer.

## Viewport capture

- `captureDisplayMediaViewport(options?)`: zero-dependency viewport capture via `getDisplayMedia`.
  Sets an ephemeral `CaptureHandle` to guard against selecting a different tab, hides the overlay
  after consent, crops browser scrollbar gutters, encodes PNG, checks DOM drift via
  `recheckSnapshot`, and always stops tracks and restores overlay/handle in `finally`.
- `captureSnapdomViewport(options)`: captures the viewport using a caller-injected `SnapdomFn`
  (zero static dependency). Validates output with an 8×8 blank-canvas pixel gate, draws diagonal
  gap hatching with badges over uncapturable `video`, `webgl` (detected from DOM metadata and blank
  canvas regions without allocating new WebGL contexts), and cross-origin `iframe` regions, and
  checks DOM drift.

## Runtime diagnostics collectors

- `createConsoleErrorCollector(options?)`: bounded ring buffer for `console.error`, `console.warn`,
  window `error`, and `unhandledrejection`.
- `createFailedRequestCollector(options?)`: bounded ring buffer for failed `fetch` and
  `XMLHttpRequest` calls (`status >= 400`, or `status: 0` on network error/timeout).

Both collectors expose idempotent `start()`, `stop()`, `query({ since, until, limit })`, and
`clear()`, and restore all patched globals and listeners cleanly on `stop()`.

## Checks in a real browser

`test-pages/overlays.html` runs every DOM hit-testing and privacy case above.
