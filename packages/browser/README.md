# @ua/browser

Browser kernel of pinmark: names the page element under an annotation, finds areas that must be
blacked out, composes images and stores sessions.

## What `confidence` promises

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

## What counts as hidden text

Not in `textSnippet`: `display: none`, `visibility`, `opacity: 0`, `filter: opacity(0)`,
`content-visibility: hidden`, closed `<details>`, clip shapes that are empty at any size
(`inset(50%)`, `circle(0)`, `clip: rect(0 0 0 0)`), a scale of zero, clipped boxes of at most one
pixel, transparent letters without a background showing through, `font-size: 0`, and text moved off
the page by `text-indent` or `position`.

Still counted as visible, because the answer would be a guess: opacity or size close to zero, text in
the colour of its background, masks, clip shapes in pixels or paths, and text behind other elements.

## Areas for privacy

`prepareDomSnapshot` and `recheckSnapshot` return two lists in percent of the viewport:

- `sensitiveRects`: password fields, payment card fields (by `autocomplete`, usual `name` / `id`, or
  `inputmode="numeric"` with a `maxlength` of 16 to 19), `[data-private]` and cross-origin frames.
  Black them out. The value of a field is never read.
- `uninspectableRects`: custom elements that show something their own children do not explain, which
  points to a closed shadow root. Nobody can search it, so ask the user to check the area.

Not covered by either list: a closed shadow root that shows all children of its host in slots next to
content of its own, one whose host has no size, and one on a built-in element such as `<div>`.

## Checks in a real browser

`test-pages/overlays.html` runs every case above.
