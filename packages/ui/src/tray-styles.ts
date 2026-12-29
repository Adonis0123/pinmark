/** Styles of the reference images, for the `below` slot of a composer. */
export const TRAY_CSS = `
.thumbs {
  --thumb: 64px;
  --remove: 24px;
  display: flex;
  gap: 8px;
  margin: 0;
  padding: 2px 12px 8px;
  overflow-x: auto;
  overflow-y: hidden;
  overscroll-behavior: contain;
  scroll-padding-inline: 24px;
  scrollbar-width: thin;
  scrollbar-color: var(--scroll-thumb, var(--composer-scroll, rgb(15 23 42 / 0.24))) transparent;
  touch-action: pan-x pinch-zoom;
  list-style: none;
}
.thumbs::-webkit-scrollbar { height: 4px; }
.thumbs::-webkit-scrollbar-track { background: transparent; }
.thumbs::-webkit-scrollbar-thumb {
  background: var(--scroll-thumb, var(--composer-scroll, rgb(15 23 42 / 0.24)));
  border-radius: 999px;
}
.thumb { position: relative; flex: none; width: var(--thumb); height: var(--thumb); }
.thumb button { margin: 0; padding: 0; border: 0; background: none; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.thumb .thumb-open {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 8px;
  background: var(--surface-subtle, var(--pinmark-surface-subtle, #f4f4f5));
  cursor: zoom-in;
}
.thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 8px;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink, var(--pinmark-ink, #09090b)) 10%, transparent);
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
  border: 2.5px solid color-mix(in srgb, var(--blue, var(--pinmark-accent, #2563eb)) 24%, transparent);
  border-top-color: var(--blue, var(--pinmark-accent, #2563eb));
  border-radius: 50%;
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--surface, var(--pinmark-surface, #ffffff)) 88%, transparent);
  background: color-mix(in srgb, var(--surface, var(--pinmark-surface, #ffffff)) 88%, transparent);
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
.thumb-remove::before { content: ""; position: absolute; width: 20px; height: 20px; border-radius: 50%; background: rgb(9 9 11 / 0.72); transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1); }
@media (hover: hover) and (pointer: fine) { .thumb-remove:hover::before { background: #09090b; } }
.thumb-remove .icon { position: relative; display: inline-flex; }
.thumb-remove svg { width: 13px; height: 13px; stroke-width: 2.2; }
.tray-note { margin: 0; padding: 2px 12px 6px; color: var(--muted, var(--pinmark-muted, #64748b)); font-size: 12px; line-height: 17px; overflow-wrap: anywhere; }
.tray-note[data-tone="error"] { color: var(--danger, var(--pinmark-danger, #dc2626)); }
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
.image-view::backdrop { background: rgb(9 9 11 / 0.72); }
.image-view img { max-width: 100%; max-height: calc(100dvh - 40px); min-height: 0; border-radius: 10px; background: var(--surface, var(--pinmark-surface, #ffffff)); box-shadow: 0 16px 40px rgb(0 0 0 / 0.45); }
.image-view button {
  position: absolute;
  top: 16px;
  right: 16px;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 1px solid var(--border, var(--pinmark-line, rgb(15 23 42 / 0.12)));
  border-radius: 50%;
  background: var(--surface, var(--pinmark-surface, #ffffff));
  color: var(--ink, var(--pinmark-ink, #09090b));
  box-shadow: var(--float, var(--pinmark-shadow, 0 10px 28px rgb(15 23 42 / 0.16)));
  cursor: pointer;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
}
@media (hover: hover) and (pointer: fine) { .image-view button:hover { background: var(--hover, var(--pinmark-hover, rgb(15 23 42 / 0.08))); } }
@media (pointer: coarse) {
  .thumbs { --thumb: 76px; --remove: 44px; gap: 6px; padding: 8px 12px 6px; }
  /* No farther out than the gap, or the next image would cover its edge. */
  .thumb .thumb-remove { top: -8px; right: -6px; }
  .thumb-remove::before { width: 24px; height: 24px; }
  .image-view button { width: 44px; height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .thumb-remove::before, .image-view button { transition: none; }
  .thumb:not([data-state="ready"])::after { animation-duration: 2.4s, 1ms; }
}
`;
