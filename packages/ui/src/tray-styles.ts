/** Styles of the reference images, for the `below` slot of a composer. */
export const TRAY_CSS = `
.thumbs {
  --thumb: 64px;
  --remove: 24px;
  display: flex;
  gap: 8px;
  margin: 0;
  padding: 6px 6px 4px;
  overflow-x: auto;
  overflow-y: hidden;
  overscroll-behavior: contain;
  scroll-padding-inline: 24px;
  scrollbar-width: none;
  touch-action: pan-x pinch-zoom;
  list-style: none;
}
.thumb { position: relative; flex: none; width: var(--thumb); height: var(--thumb); }
.thumb button { margin: 0; padding: 0; border: 0; background: none; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.thumb .thumb-open { display: block; width: 100%; height: 100%; border-radius: 10px; background: var(--surface-subtle, var(--pinmark-surface-subtle, #e6e6e6)); cursor: zoom-in; }
.thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 10px;
  box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.06);
}
.thumb[data-state="loading"] img { opacity: 0; }
/* Late, so that quick images do not flash a sign of progress. */
.thumb:not([data-state="ready"])::after {
  content: "";
  position: absolute;
  left: calc(50% - 10px);
  top: calc(50% - 10px);
  box-sizing: border-box;
  width: 20px;
  height: 20px;
  border: 2.5px solid rgb(255 255 255 / 0.55);
  border-top-color: var(--blue, var(--pinmark-accent, #2563eb));
  border-radius: 50%;
  box-shadow: 0 0 0 4px rgb(255 255 255 / 0.85);
  background: rgb(255 255 255 / 0.85);
  pointer-events: none;
  animation: thumb-spin 0.8s linear infinite, thumb-late 120ms 160ms backwards;
}
@keyframes thumb-spin { to { transform: rotate(1turn); } }
@keyframes thumb-late { from { opacity: 0; } }
.thumb .thumb-remove {
  position: absolute;
  top: 2px;
  right: 2px;
  display: grid;
  place-items: center;
  width: var(--remove);
  height: var(--remove);
  /* Square, because the rounded corners of a button cannot be hit. */
  border-radius: 0;
  color: #ffffff;
}
.thumb .thumb-remove:focus-visible { outline: none; }
.thumb-remove:focus-visible::before { outline: 2px solid var(--blue, var(--pinmark-accent, #2563eb)); outline-offset: 2px; }
/* Smaller than the button, so that the target stays easy to hit. */
.thumb-remove::before { content: ""; position: absolute; width: 20px; height: 20px; border-radius: 50%; background: rgb(0 0 0 / 0.66); }
@media (hover: hover) and (pointer: fine) { .thumb-remove:hover::before { background: #000000; } }
.thumb-remove .icon { position: relative; display: inline-flex; }
.thumb-remove svg { width: 13px; height: 13px; stroke-width: 2.2; }
.tray-note { margin: 0; padding: 4px 8px 4px 6px; color: var(--muted, var(--pinmark-muted, #6b6b6b)); font-size: 13px; line-height: 18px; overflow-wrap: anywhere; }
.tray-note[data-tone="error"] { color: var(--danger, var(--pinmark-danger, #c62828)); }
.tray-note > span { display: block; }
.tray-note > span + span { margin-top: 4px; }
/* data-room on the composer: there is no room for all of it. */
.composer[data-room] .thumbs { --thumb: 56px; }
.composer:is([data-room="scarce"], [data-room="over"], [data-room="none"]) > .thumbs { flex: 0 1 auto; min-height: 44px; overflow-y: auto; touch-action: pan-x pan-y pinch-zoom; }
.composer[data-room="none"] > .thumbs { min-height: 0; }
/* Fades the ends where images are cut off, like the edges of the text. */
@supports (animation-timeline: scroll()) {
  .thumbs { --start: left; --end: right; animation: thumbs-cut linear both; animation-timeline: scroll(self inline); }
  .thumbs:dir(rtl) { --start: right; --end: left; }
  @keyframes thumbs-cut {
    0% { mask-image: linear-gradient(to var(--start), rgb(0 0 0 / 0.12), #000 24px); }
    2%, 98% { mask-image: linear-gradient(to var(--end), rgb(0 0 0 / 0.12), #000 24px, #000 calc(100% - 24px), rgb(0 0 0 / 0.12)); }
    100% { mask-image: linear-gradient(to var(--end), rgb(0 0 0 / 0.12), #000 24px); }
  }
}
.image-view { max-width: none; max-height: none; width: 100vw; height: 100dvh; margin: 0; padding: 20px; border: 0; background: none; overflow: hidden; }
.image-view[open] { display: grid; place-items: center; }
.image-view::backdrop { background: rgb(0 0 0 / 0.72); }
.image-view img { max-width: 100%; max-height: calc(100dvh - 40px); min-height: 0; border-radius: 10px; background: var(--surface, var(--pinmark-surface, #ffffff)); }
.image-view button { position: absolute; top: 16px; right: 16px; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; background: var(--surface, var(--pinmark-surface, #ffffff)); color: var(--ink, var(--pinmark-ink, #0d0d0d)); cursor: pointer; }
@media (hover: hover) and (pointer: fine) { .image-view button:hover { background: var(--hover, var(--pinmark-hover, #ececec)); } }
@media (pointer: coarse) {
  .thumbs { --thumb: 76px; --remove: 44px; gap: 6px; padding: 10px 10px 4px 6px; }
  /* No farther out than the gap, or the next image would cover its edge. */
  .thumb .thumb-remove { top: -8px; right: -6px; }
  .thumb-remove::before { width: 24px; height: 24px; }
}
@media (prefers-reduced-motion: reduce) { .thumb:not([data-state="ready"])::after { animation-duration: 2.4s, 1ms; } }
`;
