/**
 * Works in any root, also without the rest of the layer. Set the `--composer-*` properties on the
 * element to change colours or `--composer-text` for the height at which the text starts to scroll.
 * Inside `<pinmark-annotator>`, tokens inherit from `--pinmark-*` and light/dark themes while
 * preserving explicit `--composer-*` overrides.
 * With a `max-height` on the element the text gives way to what is below it, down to three lines.
 */
export const COMPOSER_CSS = `
.composer {
  --accent: var(--composer-accent, var(--blue, var(--pinmark-accent, #2563eb)));
  --accent-hover: var(--composer-accent-hover, var(--blue-hover, var(--pinmark-accent-hover, #1d4ed8)));
  --accent-press: var(--composer-accent-press, var(--blue-press, var(--pinmark-accent-press, #1e40af)));
  --accent-idle: var(--composer-accent-idle, var(--blue-idle, var(--pinmark-accent-idle, #a9c4f5)));
  --note-surface: var(--composer-surface, var(--surface, var(--pinmark-surface, #ffffff)));
  --note-ink: var(--composer-ink, var(--ink, var(--pinmark-ink, #0d0d0d)));
  --note-muted: var(--composer-muted, var(--muted, var(--pinmark-muted, #6b6b6b)));
  --note-hover: var(--composer-hover, var(--hover, var(--pinmark-hover, #f2f2f2)));
  --note-press: var(--composer-press, var(--press, var(--pinmark-press, #e6e6e6)));
  --note-danger: var(--composer-danger, var(--danger, var(--pinmark-danger, #c62828)));
  --note-shadow: var(--composer-shadow, var(--float, var(--pinmark-shadow, 0 0 1px rgb(0 0 0 / 0.22), 0 4px 16px rgb(0 0 0 / 0.1))));
  --note-drop: var(--composer-drop, var(--blue-tint, var(--pinmark-accent-tint, #e6eefe)));
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 324px;
  max-width: 100%;
  padding: 6px;
  border-radius: 14px;
  background: var(--note-surface);
  color: var(--note-ink);
  box-shadow: var(--note-shadow);
  font: 400 14px/20px ui-sans-serif, -apple-system, system-ui, "Segoe UI", Helvetica, Arial, sans-serif;
  text-align: start;
  pointer-events: auto;
  touch-action: pinch-zoom;
}
/* Without weight, so that a caller can place the box in any way. */
:where(.composer) { position: relative; }
.composer *, .composer *::before, .composer *::after { box-sizing: border-box; }
.composer [hidden] { display: none !important; }
.composer > * { flex: none; }
.composer[data-ring]:has(textarea:focus) { box-shadow: 0 0 0 2px var(--accent), 0 4px 16px rgb(0 0 0 / 0.12); }
/* Lies on top, so that nothing moves under the files that are held there. */
.composer[data-drop]::after {
  content: attr(data-drop-label);
  position: absolute;
  inset: 0;
  z-index: 1;
  display: grid;
  place-items: center;
  box-sizing: border-box;
  border: 2px dashed var(--accent);
  border-radius: inherit;
  background: var(--note-drop);
  color: var(--accent-hover);
  font-weight: 600;
  pointer-events: none;
}
.composer > .composer-row { display: flex; flex: 0 1 auto; align-items: flex-end; gap: 4px; min-height: 32px; max-height: var(--composer-text, 172px); }
/* The text gives way before the images do. */
.composer[data-room] > .composer-row { flex-shrink: 1000; }
.composer textarea {
  flex: 1;
  align-self: stretch;
  min-width: 0;
  min-height: 32px;
  max-height: var(--composer-text, 172px);
  margin: 0;
  padding: 6px 4px;
  border: 0;
  outline: none;
  background: none;
  color: inherit;
  font: inherit;
  resize: none;
  field-sizing: content;
  overflow-x: hidden;
  overflow-y: auto;
  overflow-wrap: anywhere;
  overscroll-behavior: contain;
  scroll-padding-block: 20px;
  touch-action: pinch-zoom;
  caret-color: var(--accent);
  /* A lone thumb beside the text looks like a second caret. The faded edges tell that there is more. */
  scrollbar-width: none;
  --above: #000;
  --below: #000;
  mask-image: linear-gradient(var(--above), #000 20px, #000 calc(100% - 20px), var(--below));
}
.composer textarea[data-above] { --above: rgb(0 0 0 / 0.12); }
.composer textarea[data-below] { --below: rgb(0 0 0 / 0.12); }
.composer textarea:is([data-above], [data-below]) { touch-action: pan-y pinch-zoom; }
.composer textarea::placeholder { color: var(--note-muted); opacity: 1; }
.composer :is(.composer-submit, .composer-tool) {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 32px;
  height: 32px;
  margin: 0;
  padding: 0;
  border: 0;
  cursor: pointer;
  transition: background-color 120ms linear, color 120ms linear;
  -webkit-tap-highlight-color: transparent;
}
.composer :is(button, a):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.composer .composer-tool { border-radius: 9px; background: none; color: var(--note-muted); }
@media (hover: hover) and (pointer: fine) { .composer .composer-tool:hover { background: var(--note-hover); color: var(--note-ink); } }
.composer .composer-tool:active { background: var(--note-press); }
/* Tab reaches it before the trailing controls, the eye finds it in the corner. */
.composer .composer-submit { order: 1; border-radius: 50%; background: var(--accent); color: #ffffff; }
@media (hover: hover) and (pointer: fine) { .composer .composer-submit:hover { background: var(--accent-hover); } }
.composer .composer-submit:active { background: var(--accent-press); }
.composer .composer-submit:disabled { background: var(--accent-idle); cursor: default; }
.composer .composer-submit .icon { display: inline-flex; }
.composer-spinner { display: none; width: 16px; height: 16px; border: 2px solid rgb(255 255 255 / 0.4); border-top-color: #ffffff; border-radius: 50%; animation: composer-spin 0.8s linear infinite; }
.composer .composer-submit[aria-busy] .icon { display: none; }
.composer .composer-submit[aria-busy] .composer-spinner { display: block; }
@keyframes composer-spin { to { transform: rotate(1turn); } }
.composer-status { margin: 0; padding: 4px 8px 4px 6px; color: var(--note-muted); font-size: 13px; line-height: 18px; font-variant-numeric: tabular-nums; }
.composer-status[data-tone="error"] { color: var(--note-danger); }
@media (pointer: coarse) {
  /* Below 16 px iOS zooms the page when the field gets the focus. */
  .composer textarea { padding-block: 10px; font-size: 16px; line-height: 24px; }
  .composer textarea, .composer > .composer-row { min-height: 44px; }
  .composer :is(.composer-submit, .composer-tool) { width: 44px; height: 44px; }
}
@media (prefers-reduced-motion: reduce) { .composer-spinner { animation-duration: 2.4s; } }
`;
