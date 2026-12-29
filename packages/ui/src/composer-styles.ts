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
  --accent-idle: var(--composer-accent-idle, var(--blue-idle, var(--pinmark-accent-idle, #93c5fd)));
  --note-surface: var(--composer-surface, var(--surface, var(--pinmark-surface, #ffffff)));
  --note-surface-subtle: var(--composer-surface-subtle, var(--surface-subtle, var(--pinmark-surface-subtle, #f4f4f5)));
  --note-ink: var(--composer-ink, var(--ink, var(--pinmark-ink, #09090b)));
  --note-muted: var(--composer-muted, var(--muted, var(--pinmark-muted, #64748b)));
  --note-hover: var(--composer-hover, var(--hover, var(--pinmark-hover, rgb(15 23 42 / 0.06))));
  --note-press: var(--composer-press, var(--press, var(--pinmark-press, rgb(15 23 42 / 0.11))));
  --note-border: var(--composer-border, var(--border, var(--pinmark-line, rgb(15 23 42 / 0.12))));
  --note-divider: var(--composer-divider, var(--divider, rgb(15 23 42 / 0.07)));
  --note-danger: var(--composer-danger, var(--danger, var(--pinmark-danger, #dc2626)));
  --note-danger-bg: var(--composer-danger-bg, var(--danger-bg, var(--pinmark-danger-bg, rgb(220 38 38 / 0.09))));
  --note-shadow: var(--composer-shadow, var(--float, var(--pinmark-shadow, 0 10px 28px rgb(15 23 42 / 0.12), 0 2px 6px rgb(15 23 42 / 0.06))));
  --note-drop: var(--composer-drop, var(--blue-tint, var(--pinmark-accent-tint, #eff6ff)));
  --note-scroll: var(--composer-scroll, var(--scroll-thumb, rgb(15 23 42 / 0.24)));
  color-scheme: var(--composer-color-scheme, light);
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 316px;
  max-width: 100%;
  padding: 0;
  border: 1px solid var(--note-border);
  border-radius: 12px;
  background: var(--note-surface);
  color: var(--note-ink);
  box-shadow: var(--note-shadow);
  overflow: hidden;
  font: 400 13.5px/20px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
  text-align: start;
  pointer-events: auto;
  touch-action: pinch-zoom;
  transition: border-color 160ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 160ms cubic-bezier(0.22, 1, 0.36, 1);
}
/* Without weight, so that a caller can place the box in any way. */
:where(.composer) { position: relative; }
.composer *, .composer *::before, .composer *::after { box-sizing: border-box; }
.composer [hidden] { display: none !important; }
.composer > * { flex: none; }
.composer:has(textarea:focus) {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--note-border));
}
.composer[data-ring]:has(textarea:focus) {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 26%, transparent), var(--note-shadow);
}
/* Lies on top, so that nothing moves under the files that are held there. */
.composer[data-drop]::after {
  content: attr(data-drop-label);
  position: absolute;
  inset: 0;
  z-index: 2;
  display: grid;
  place-items: center;
  box-sizing: border-box;
  border: 2px dashed var(--accent);
  border-radius: inherit;
  background: color-mix(in srgb, var(--note-drop) 92%, var(--note-surface));
  color: var(--accent-hover);
  font-weight: 600;
  pointer-events: none;
}

/* Optional compact context row (mark seq + snapped element tag + Esc hint) */
.composer-ctx {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px 0;
  font-size: 11px;
  line-height: 16px;
  color: var(--note-muted);
}
.composer-ctx-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.composer-ctx-badge {
  display: inline-grid;
  place-items: center;
  flex: none;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--accent);
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.composer-ctx-target {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  color: var(--note-muted);
}
.composer-ctx-hint {
  flex: none;
  font-size: 11px;
  color: var(--note-muted);
  white-space: nowrap;
}

/* Zone 1: Full-width auto-growing writing surface */
.composer > .composer-row {
  display: flex;
  flex: 0 1 auto;
  align-items: stretch;
  min-height: 44px;
  max-height: var(--composer-text, 156px);
  padding: 10px 12px 8px;
}
.composer-ctx + .composer-row {
  padding-top: 7px;
}
/* The text gives way before the footer and images do. */
.composer[data-room] > .composer-row { flex: 1 1 auto; flex-shrink: 1000; min-height: 0 !important; }
.composer[data-room] textarea { min-height: 0; max-height: 100%; }
.composer textarea {
  flex: 1;
  align-self: stretch;
  width: 100%;
  min-width: 0;
  min-height: 26px;
  max-height: calc(var(--composer-text, 156px) - 18px);
  margin: 0;
  padding: 0 4px 0 0;
  border: 0;
  outline: none;
  background: none;
  color: inherit;
  font: inherit;
  line-height: 1.5;
  resize: none;
  field-sizing: content;
  overflow-x: hidden;
  overflow-y: auto;
  overflow-wrap: anywhere;
  overscroll-behavior: contain;
  scroll-padding-block: 16px;
  touch-action: pinch-zoom;
  caret-color: var(--accent);
  scrollbar-width: thin;
  scrollbar-color: var(--note-scroll) transparent;
}
.composer textarea::-webkit-scrollbar { width: 5px; }
.composer textarea::-webkit-scrollbar-track { background: transparent; }
.composer textarea::-webkit-scrollbar-thumb {
  background: var(--note-scroll);
  border-radius: 999px;
}
.composer textarea:is([data-above], [data-below]) { touch-action: pan-y pinch-zoom; }
.composer textarea::placeholder { color: var(--note-muted); opacity: 1; }

/* Zone 2: Hairline-separated utility footer — always reserved first */
.composer-footer {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px 6px 10px;
  border-top: 1px solid var(--note-divider);
}
.composer-footer-left,
.composer-footer-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.composer-hint {
  font-size: 11px;
  line-height: 16px;
  color: var(--note-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.composer :is(.composer-submit, .composer-tool) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1),
              color 140ms cubic-bezier(0.22, 1, 0.36, 1),
              opacity 140ms cubic-bezier(0.22, 1, 0.36, 1);
  -webkit-tap-highlight-color: transparent;
}
.composer :is(button, a):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.composer .composer-tool {
  width: 28px;
  height: 28px;
  background: transparent;
  color: var(--note-muted);
}
.composer .composer-tool svg { width: 17px; height: 17px; }
@media (hover: hover) and (pointer: fine) {
  .composer .composer-tool:hover { background: var(--note-hover); color: var(--note-ink); }
  .composer .composer-tool[data-tone="danger"]:hover { background: var(--note-danger-bg); color: var(--note-danger); }
}
.composer .composer-tool:active { background: var(--note-press); }
.composer .composer-tool[data-tone="danger"]:active { background: var(--note-danger-bg); color: var(--note-danger); }

.composer .composer-submit {
  min-width: 28px;
  height: 28px;
  padding: 0 7px;
  gap: 4px;
  background: var(--accent);
  color: #ffffff;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}
.composer .composer-submit[data-labeled] { padding: 0 10px 0 8px; }
.composer .composer-submit svg { width: 15px; height: 15px; stroke-width: 2; }
@media (hover: hover) and (pointer: fine) {
  .composer .composer-submit:hover:not(:disabled) { background: var(--accent-hover); }
}
.composer .composer-submit:active:not(:disabled) { background: var(--accent-press); }
.composer .composer-submit:disabled {
  background: var(--accent-idle);
  opacity: 0.72;
  cursor: default;
}
.composer .composer-submit .icon { display: inline-flex; }
.composer-spinner {
  display: none;
  width: 14px;
  height: 14px;
  border: 2px solid rgb(255 255 255 / 0.4);
  border-top-color: #ffffff;
  border-radius: 50%;
  animation: composer-spin 0.8s linear infinite;
}
.composer .composer-submit[aria-busy] .icon,
.composer .composer-submit[aria-busy] .composer-submit-label { display: none; }
.composer .composer-submit[aria-busy] .composer-spinner { display: block; }
@keyframes composer-spin { to { transform: rotate(1turn); } }

.composer-status {
  margin: 0;
  padding: 2px 12px 6px;
  color: var(--note-muted);
  font-size: 12px;
  line-height: 17px;
  font-variant-numeric: tabular-nums;
}
.composer-status[data-tone="error"] { color: var(--note-danger); }

@media (pointer: coarse) {
  /* Below 16 px iOS zooms the page when the field gets the focus. */
  .composer textarea { font-size: 16px; line-height: 24px; min-height: 44px; }
  .composer > .composer-row { min-height: 56px; padding: 10px 12px; }
  /* In short landscape touch viewports, keep the footer unclipped and let the textarea scroll. */
  .composer[data-room] > .composer-row { min-height: 0; padding: 6px 12px; }
  .composer[data-room] textarea { min-height: 0; }
  .composer .composer-tool { width: 44px; height: 44px; border-radius: 8px; }
  .composer .composer-submit { min-width: 44px; height: 44px; padding: 0 12px; border-radius: 8px; font-size: 14px; }
  .composer-hint, .composer-ctx-hint { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .composer, .composer :is(.composer-submit, .composer-tool) { transition: none; }
  .composer-spinner { animation-duration: 2.4s; }
}
`;
