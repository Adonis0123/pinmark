import { COMPOSER_CSS } from './composer-styles.js';
import { TRAY_CSS } from './tray-styles.js';

/** Times and easing are shared on purpose. */
export const CSS = `
:host {
  --blue: var(--pinmark-accent, #2563eb);
  --blue-hover: var(--pinmark-accent-hover, #1d4ed8);
  --blue-press: var(--pinmark-accent-press, #1e40af);
  --blue-idle: var(--pinmark-accent-idle, #93c5fd);
  --blue-fg: var(--pinmark-accent, #2563eb);
  --blue-tint: var(--pinmark-accent-tint, #eff6ff);
  --blue-tint-hover: color-mix(in srgb, var(--blue) 15%, transparent);
  --surface: var(--pinmark-surface, #ffffff);
  --surface-subtle: var(--pinmark-surface-subtle, #f4f4f5);
  --backdrop: var(--pinmark-backdrop, #f8fafc);
  --ink: var(--pinmark-ink, #09090b);
  --muted: var(--pinmark-muted, #64748b);
  --hover: var(--pinmark-hover, rgb(15 23 42 / 0.06));
  --press: var(--pinmark-press, rgb(15 23 42 / 0.11));
  --line: var(--pinmark-line, rgb(15 23 42 / 0.12));
  --border: var(--line);
  --divider: color-mix(in srgb, var(--ink) 8%, transparent);
  --input-line: color-mix(in srgb, var(--ink) 16%, transparent);
  --btn-bg: var(--surface-subtle);
  --btn-active: var(--press);
  --disabled-ink: color-mix(in srgb, var(--muted) 56%, transparent);
  --danger: var(--pinmark-danger, #dc2626);
  --danger-bg: var(--pinmark-danger-bg, rgb(220 38 38 / 0.09));
  --danger-bg-hover: color-mix(in srgb, var(--danger) 15%, transparent);
  --danger-bg-press: color-mix(in srgb, var(--danger) 22%, transparent);
  --danger-ink: #991b1b;
  --warning-bg: var(--pinmark-warning-bg, #fef9ec);
  --warning-ink: var(--pinmark-warning-ink, #784b0a);
  --success: #15803d;
  --scroll-thumb: rgb(15 23 42 / 0.24);
  --float: var(--pinmark-shadow, 0 10px 28px rgb(15 23 42 / 0.12), 0 2px 6px rgb(15 23 42 / 0.06));
  --media-shadow: 0 0 0 1px rgb(15 23 42 / 0.08), 0 12px 32px rgb(15 23 42 / 0.1);
  --scrim: rgb(15 23 42 / 0.36);
  --composer-color-scheme: light;
  --ease: cubic-bezier(0.22, 1, 0.36, 1);
  --time: 160ms;
  --note-in: 150ms cubic-bezier(0.22, 1, 0.36, 1);
  color-scheme: light;
}
:host([data-theme="light"]) {
  color-scheme: light;
}
:host([data-theme="dark"]) {
  /* Keep primary fill >= 4.5:1 against #ffffff at rest (5.17:1) and hover (6.70:1). */
  --blue: var(--pinmark-accent, #2563eb);
  --blue-hover: var(--pinmark-accent-hover, #1d4ed8);
  --blue-press: var(--pinmark-accent-press, #1e40af);
  --blue-idle: var(--pinmark-accent-idle, #1e3a5f);
  --blue-fg: var(--pinmark-accent, #60a5fa);
  --blue-tint: var(--pinmark-accent-tint, rgb(59 130 246 / 0.2));
  --blue-tint-hover: color-mix(in srgb, var(--blue) 26%, transparent);
  --surface: var(--pinmark-surface, #18181b);
  --surface-subtle: var(--pinmark-surface-subtle, #222226);
  --backdrop: var(--pinmark-backdrop, #09090b);
  --ink: var(--pinmark-ink, #f4f4f5);
  --muted: var(--pinmark-muted, #a1a1aa);
  --hover: var(--pinmark-hover, rgb(255 255 255 / 0.08));
  --press: var(--pinmark-press, rgb(255 255 255 / 0.14));
  --line: var(--pinmark-line, rgb(255 255 255 / 0.12));
  --border: var(--line);
  --divider: rgb(255 255 255 / 0.08);
  --input-line: rgb(255 255 255 / 0.18);
  --btn-bg: #27272a;
  --btn-active: #3f3f46;
  --disabled-ink: #71717a;
  --danger: var(--pinmark-danger, #f87171);
  --danger-bg: var(--pinmark-danger-bg, rgb(239 68 68 / 0.15));
  --danger-bg-hover: color-mix(in srgb, var(--danger) 24%, transparent);
  --danger-bg-press: color-mix(in srgb, var(--danger) 32%, transparent);
  --danger-ink: #fecaca;
  --warning-bg: var(--pinmark-warning-bg, rgb(245 158 11 / 0.16));
  --warning-ink: var(--pinmark-warning-ink, #fde68a);
  --success: #34d399;
  --scroll-thumb: rgb(255 255 255 / 0.28);
  --float: var(--pinmark-shadow, 0 12px 32px rgb(0 0 0 / 0.48), 0 2px 6px rgb(0 0 0 / 0.3));
  --media-shadow: 0 0 0 1px rgb(255 255 255 / 0.1), 0 14px 36px rgb(0 0 0 / 0.55);
  --scrim: rgb(0 0 0 / 0.58);
  --composer-color-scheme: dark;
  color-scheme: dark;
}
/* The host resets everything inline, so inherited properties start here. */
.ui {
  display: contents;
  font: 400 13.5px/20px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
button, textarea, select { font: inherit; color: inherit; margin: 0; }
button {
  border: 0;
  background: none;
  padding: 0;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
button:disabled { cursor: default; }
:focus { outline: none; }
:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
[tabindex="-1"]:focus-visible { outline: none; }
::selection { background: var(--blue-tint); }
.icon { display: inline-flex; flex: none; }

/* Media ------------------------------------------------------------------ */
.backdrop { position: absolute; inset: 0; background: var(--backdrop); }
.media {
  position: absolute;
  border-radius: 12px;
  background: var(--surface-subtle);
  box-shadow: var(--media-shadow);
  overflow: hidden;
}
.media img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: fill;
  opacity: 1;
  transition: opacity var(--time) var(--ease);
  user-select: none;
  -webkit-user-drag: none;
}
.media[data-exact] { border-radius: 0; box-shadow: none; }
.media[data-state="loading"] img, .media[data-state="error"] img { opacity: 0; }
.media[data-state="loading"]::before {
  content: "";
  position: absolute;
  inset: 0;
  background: var(--press);
  animation: pulse 1.1s ease-in-out infinite alternate;
}
@keyframes pulse { from { opacity: 0.15; } to { opacity: 0.9; } }
.surface {
  position: absolute;
  cursor: crosshair;
  touch-action: none;
  pointer-events: auto;
  user-select: none;
  -webkit-user-select: none;
}
.surface[aria-disabled="true"] { cursor: default; }

/* Marks ------------------------------------------------------------------ */
.marks { position: absolute; inset: 0; pointer-events: none; }
.pin { position: absolute; left: 0; top: 0; width: 28px; height: 28px; pointer-events: auto; border-radius: 50%; }
.pin[data-draggable] { cursor: grab; }
.pin[data-dragging] { cursor: grabbing; }
.marks[data-passive] .pin,
.marks[data-passive] .box,
.marks[data-passive] .arrow-hit,
.marks[data-passive] .resize-handle,
.marks[data-passive] .arrow-handle,
.marks[data-passive] .arrow-flip { pointer-events: none; }
.bubble {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  background: var(--blue);
  border: 1.5px solid #ffffff;
  border-radius: 50% 50% 50% 3px;
  box-shadow: 0 2px 6px rgb(0 0 0 / 0.24);
  color: #ffffff;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  transform-origin: 0 100%;
  /* In step with the note beside it. */
  transition: transform var(--note-in), opacity var(--note-in), background-color 140ms var(--ease);
}
.pin[data-instant] .bubble { transition-property: background-color; }
.pin[data-flip-x] .bubble { border-radius: 50% 50% 3px 50%; transform-origin: 100% 100%; }
.pin[data-flip-y] .bubble { border-radius: 3px 50% 50% 50%; transform-origin: 0 0; }
.pin[data-flip-x][data-flip-y] .bubble { border-radius: 50% 3px 50% 50%; transform-origin: 100% 0; }
@media (hover: hover) and (pointer: fine) { .pin:hover .bubble { background: var(--blue-hover); } }
.pin:active .bubble { background: var(--blue-press); transform: scale(0.94); }
.pin-note {
  position: absolute;
  left: 36px;
  top: 0;
  display: grid;
  gap: 2px;
  width: max-content;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: var(--float);
  color: var(--ink);
  font-size: 13px;
  line-height: 18px;
  text-align: start;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--time) var(--ease);
}
.pin-note:empty { display: none; }
.pin-text { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; white-space: pre-line; overflow-wrap: anywhere; }
.pin-images { display: flex; align-items: center; gap: 5px; white-space: nowrap; }
.pin-note .icon { color: var(--blue); }
.pin-note svg { width: 17px; height: 17px; }
.pin[data-flip-note] .pin-note { left: auto; right: 36px; }
.pin:focus-visible { z-index: 1; }
.pin:focus-visible:not([data-selected]) .pin-note { opacity: 1; }
/* A tap leaves :hover on the pin until the next tap elsewhere, and its note would stay with it. */
@media (hover: hover) and (pointer: fine) {
  .pin:hover { z-index: 1; }
  .pin:hover:not([data-selected]) .pin-note { opacity: 1; }
}
.pin[data-selected] .bubble {
  background: var(--blue);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--blue) 35%, transparent), 0 2px 6px rgb(0 0 0 / 0.24);
}
@starting-style { .bubble { transform: scale(0.85); opacity: 0; } }
.box, .drag {
  position: absolute;
  left: 0;
  top: 0;
  border: 2px solid var(--blue);
  border-radius: 6px;
  background: color-mix(in srgb, var(--blue) 4%, transparent);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.72), inset 0 0 0 1px rgb(255 255 255 / 0.4);
}
.box[data-draggable] { pointer-events: auto; cursor: grab; }
.box[data-dragging] { cursor: grabbing; }
.box[data-selected] { background: color-mix(in srgb, var(--blue) 9%, transparent); }

/* Direct-manipulation resize handles & SVG arrows ------------------------- */
.resize-handle {
  position: absolute;
  width: 10px;
  height: 10px;
  margin: -5px 0 0 -5px;
  border-radius: 50%;
  background: var(--surface);
  border: 2px solid var(--blue);
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.25);
  pointer-events: auto;
  touch-action: none;
  transition: opacity 150ms var(--ease), transform 150ms var(--ease);
}
.resize-handle::after,
.arrow-handle::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  width: 26px;
  height: 26px;
  transform: translate(-50%, -50%);
  border-radius: 50%;
}
.resize-handle[data-corner="nw"] { left: 0; top: 0; cursor: nwse-resize; }
.resize-handle[data-corner="ne"] { left: 100%; top: 0; cursor: nesw-resize; }
.resize-handle[data-corner="sw"] { left: 0; top: 100%; cursor: nesw-resize; }
.resize-handle[data-corner="se"] { left: 100%; top: 100%; cursor: nwse-resize; }
/* Dim box handles out of the way while typing a note; reveal immediately on hover/focus. */
.marks[data-editing] .box[data-selected] .resize-handle {
  opacity: 0;
  transform: scale(0.72);
}
.marks[data-editing] .box[data-selected] .resize-handle:focus-visible {
  opacity: 1;
  transform: scale(1);
}
@media (hover: hover) and (pointer: fine) {
  .marks[data-editing] .box[data-selected] .resize-handle:hover {
    opacity: 1;
    transform: scale(1);
  }
}
.arrow-layer {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}
.arrow-hit {
  fill: none;
  stroke: transparent;
  stroke-width: 16;
  stroke-linecap: round;
  pointer-events: stroke;
  cursor: grab;
}
.arrow-hit:active { cursor: grabbing; }
.arrow-halo {
  fill: none;
  stroke: rgb(255 255 255 / 0.9);
  stroke-linecap: round;
  stroke-linejoin: round;
  pointer-events: none;
}
.arrow-stroke {
  fill: none;
  stroke: var(--blue);
  stroke-linecap: round;
  stroke-linejoin: round;
  pointer-events: none;
}
.arrow-group[data-selected] .arrow-stroke { stroke: var(--blue-hover); }
.arrow-handle {
  position: absolute;
  left: 0;
  top: 0;
  width: 12px;
  height: 12px;
  margin: -6px 0 0 -6px;
  border-radius: 50%;
  background: var(--surface);
  border: 2px solid var(--blue);
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.25);
  pointer-events: auto;
  cursor: grab;
  touch-action: none;
}
.arrow-handle[data-handle="bend"] { border-style: dashed; }
.arrow-handle:active { cursor: grabbing; }
.arrow-flip {
  position: absolute;
  left: 0;
  top: 0;
  width: 24px;
  height: 24px;
  margin: -12px 0 0 -12px;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: var(--surface);
  color: var(--ink);
  box-shadow: var(--float);
  display: inline-grid;
  place-items: center;
  pointer-events: auto;
  transition: background-color 140ms var(--ease), color 140ms var(--ease);
}
.arrow-flip svg { width: 14px; height: 14px; }
@media (hover: hover) and (pointer: fine) {
  .arrow-flip:hover { background: var(--blue-tint); color: var(--blue); }
}

.mask, .drag[data-tool="redact"] {
  position: absolute;
  left: 0;
  top: 0;
  border: 0;
  border-radius: 2px;
  background: #000000;
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.55);
}
.mask .icon-btn {
  position: absolute;
  top: 50%;
  left: 50%;
  margin: -14px 0 0 -14px;
  width: 28px;
  height: 28px;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: var(--surface);
  color: var(--ink);
  pointer-events: auto;
  box-shadow: 0 2px 6px rgb(0 0 0 / 0.35);
}
@media (hover: hover) and (pointer: fine) { .mask .icon-btn:hover { background: var(--danger-bg); color: var(--danger); } }
.crop-clip { position: absolute; overflow: hidden; }
:host([data-rounded]) .crop-clip { border-radius: 12px; }
.crop {
  position: absolute;
  left: 0;
  top: 0;
  outline: 2px solid #ffffff;
  outline-offset: -1px;
  box-shadow: 0 0 0 9999px rgb(0 0 0 / 0.5);
}
.drag[data-tool="crop"] { background: rgb(255 255 255 / 0.15); }

/* Hover highlight (magnetic target snap) ---------------------------------- */
.hover-highlight {
  position: fixed;
  left: 0;
  top: 0;
  border: 1.5px dashed var(--blue);
  border-radius: 4px;
  background: color-mix(in srgb, var(--blue) 9%, transparent);
  pointer-events: none;
  z-index: 1;
  will-change: transform, width, height;
}
.hover-pill {
  position: absolute;
  left: 0;
  top: -24px;
  max-width: 240px;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--blue);
  color: #ffffff;
  font: 500 11px/16px ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: 0 2px 6px rgb(0 0 0 / 0.22);
  pointer-events: none;
}
.hover-pill[data-below] { top: auto; bottom: -24px; }
.hover-pill[data-inside] { top: 6px; bottom: auto; }

/* Floating surfaces: menu, preview, notice share one entrance. ---- */
.float {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--float);
  pointer-events: auto;
  transition: opacity var(--time) var(--ease), transform var(--time) var(--ease);
}
@starting-style { .float { opacity: 0; transform: translateY(6px); } }

.icon-btn {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 6px;
  color: var(--muted);
  transition: background-color 140ms var(--ease), color 140ms var(--ease);
}
.icon-btn svg { width: 18px; height: 18px; }
@media (hover: hover) and (pointer: fine) { .icon-btn:hover { background: var(--hover); color: var(--ink); } }
.icon-btn:active { background: var(--press); color: var(--ink); }
.icon-btn[aria-pressed="true"], .icon-btn[aria-expanded="true"] { background: var(--blue-tint); color: var(--blue-fg); }
@media (hover: hover) and (pointer: fine) { .icon-btn[aria-pressed="true"]:hover, .icon-btn[aria-expanded="true"]:hover { background: var(--blue-tint-hover); } }
.icon-btn:disabled { color: var(--disabled-ink); background: none; }
.btn {
  flex: none;
  height: 30px;
  padding: 0 12px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  background: var(--btn-bg);
  color: var(--ink);
  transition: background-color 140ms var(--ease), color 140ms var(--ease), opacity 140ms var(--ease);
}
@media (hover: hover) and (pointer: fine) { .btn:hover { background: var(--press); } }
.btn:active { background: var(--btn-active); }
.btn:disabled { color: var(--disabled-ink); background: var(--surface-subtle); }
.btn.ghost { background: transparent; color: var(--muted); }
@media (hover: hover) and (pointer: fine) { .btn.ghost:hover { background: var(--hover); color: var(--ink); } }
.btn.ghost:active { background: var(--press); color: var(--ink); }
.btn.primary { background: var(--blue); color: #ffffff; }
@media (hover: hover) and (pointer: fine) { .btn.primary:hover:not(:disabled) { background: var(--blue-hover); } }
.btn.primary:active:not(:disabled) { background: var(--blue-press); }
.btn.primary:disabled { background: var(--blue-idle); color: #ffffff; opacity: 0.72; }
.btn.danger { background: var(--danger-bg); color: var(--danger); }
@media (hover: hover) and (pointer: fine) { .btn.danger:hover { background: var(--danger-bg-hover); } }
.btn.danger:active { background: var(--danger-bg-press); }

/* Capsule ----------------------------------------------------------------- */
.dock {
  position: absolute;
  left: 50%;
  bottom: 24px;
  width: max-content;
  max-width: calc(100% - 24px);
  transform: translate(-50%, 0) translate(var(--dx, 0px), var(--dy, 0px));
  pointer-events: none;
}
.capsule {
  display: flex;
  align-items: center;
  gap: 3px;
  height: 42px;
  padding: 0 6px 0 4px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--float);
  pointer-events: auto;
}
.capsule-sep {
  flex: none;
  width: 1px;
  height: 18px;
  margin: 0 3px;
  background: var(--divider);
}
.capsule > .spinner { margin-left: 8px; }
.grip { width: 22px; color: var(--muted); cursor: grab; touch-action: none; }
.grip:active { cursor: grabbing; }
.hint {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 210px;
  padding: 0 6px;
  color: var(--muted);
  font-size: 12.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.keys { flex: none; padding-right: 6px; color: var(--muted); font-size: 12px; white-space: nowrap; }
kbd { padding: 1px 5px; border: 1px solid var(--divider); border-radius: 5px; background: var(--surface-subtle); color: var(--ink); font: inherit; font-size: 11px; }
.capsule .btn.primary { margin: 0 2px; }
.above {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 10px + var(--lift, 0px));
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  pointer-events: none;
}
.above[data-flip-below] {
  top: calc(100% + 10px);
  bottom: auto;
  flex-direction: column-reverse;
}
.above > :is(.menu, .inspector) {
  translate: var(--popover-x, 0px) 0;
}

/* Retake / Deferred Capture Bar ------------------------------------------- */
.retake-dock {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translate(-50%, 0) translate(var(--dx, 0px), var(--dy, 0px));
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  max-width: calc(100% - 24px);
  pointer-events: none;
  z-index: 2;
}
.retake-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 42px;
  padding: 0 6px 0 4px;
  background: var(--surface);
  color: var(--ink);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--float);
  pointer-events: auto;
}
.retake-hint { padding: 0 6px; font-size: 12.5px; color: var(--muted); white-space: nowrap; }
.retake-countdown {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 0 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--blue-fg);
  white-space: nowrap;
}
.retake-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--blue-fg);
  animation: retake-pulse 1s ease-in-out infinite;
}
@keyframes retake-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.8); }
}
.retake-menu { width: 240px; }
.retake-engine-check { margin-left: auto; color: var(--blue-fg); }

/* Dev-Info Inspector Popover ---------------------------------------------- */
.inspector {
  width: 360px;
  max-width: calc(100vw - 24px);
  max-height: min(520px, var(--popover-max-h, calc(100vh - 120px - var(--lift, 0px))));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface);
  color: var(--ink);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--float);
  pointer-events: auto;
}
.inspector-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 10px 10px 14px;
  border-bottom: 1px solid var(--divider);
}
.inspector-title-group { display: flex; align-items: center; gap: 6px; min-width: 0; }
.inspector-title { margin: 0; font-size: 13.5px; font-weight: 600; line-height: 20px; }
.inspector-body {
  flex: 1;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 10px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  scrollbar-width: thin;
  scrollbar-color: var(--scroll-thumb) transparent;
}
.inspector-body::-webkit-scrollbar { width: 5px; height: 5px; }
.inspector-body::-webkit-scrollbar-track { background: transparent; }
.inspector-body::-webkit-scrollbar-thumb { background: var(--scroll-thumb); border-radius: 999px; }
.inspector-section { display: flex; flex-direction: column; gap: 6px; }
.inspector-section + .inspector-section { padding-top: 10px; border-top: 1px solid var(--divider); }
.inspector-section-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  display: flex;
  align-items: center;
  gap: 6px;
}
.inspector-row { display: flex; flex-direction: column; gap: 3px; }
.inspector-label { font-size: 12px; color: var(--muted); }
.inspector-copy-row { display: flex; align-items: flex-start; gap: 6px; }
.inspector-code {
  flex: 1;
  min-width: 0;
  margin: 0;
  padding: 4px 8px;
  border-radius: 6px;
  background: var(--surface-subtle);
  color: var(--ink);
  font: 12px/18px ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.inspector-copy {
  flex: none;
  height: 26px;
  padding: 0 8px;
  border-radius: 6px;
  background: var(--surface-subtle);
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
  transition: background-color 140ms var(--ease), color 140ms var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  .inspector-copy:hover { background: var(--hover); color: var(--ink); }
}
.inspector-copy[data-copied] { background: var(--blue-tint); color: var(--blue-fg); }
.inspector-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.inspector-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--surface-subtle);
  color: var(--ink);
  font: 11.5px/16px ui-monospace, SFMono-Regular, Menlo, monospace;
}
.inspector-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--surface-subtle);
  color: var(--muted);
}
.inspector-badge[data-level="high"] { background: var(--blue-tint); color: var(--blue-fg); }
.inspector-badge[data-level="low"],
.inspector-badge[data-level="stale"],
.inspector-badge[data-level="warn"] { background: var(--warning-bg); color: var(--warning-ink); }
.inspector-badge[data-level="error"] { background: var(--danger-bg); color: var(--danger); }
.inspector-list { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
.inspector-entry {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--surface-subtle);
  font-size: 12px;
  line-height: 17px;
}
.inspector-entry-text {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow-wrap: anywhere;
}
.inspector-empty { margin: 12px 0; text-align: center; color: var(--muted); font-size: 13px; }

.notice { display: flex; align-items: flex-start; gap: 8px; width: max-content; max-width: min(400px, calc(100vw - 24px)); padding: 9px 10px 9px 12px; }
.notice p { margin: 0; padding: 1px 4px 1px 0; }
.notice[data-tone="error"] > .icon { color: var(--danger); }
.hint[data-cut] { opacity: 0; }
.notice[data-tone="success"] > .icon { color: var(--success); }
.notice .icon-btn { width: 22px; height: 22px; border-radius: 6px; color: var(--muted); }
.notice .icon-btn svg { width: 14px; height: 14px; }
.spinner {
  flex: none;
  width: 16px;
  height: 16px;
  margin: 2px;
  border-radius: 50%;
  border: 2px solid var(--blue-tint);
  border-top-color: var(--blue);
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(1turn); } }

.menu {
  width: 296px;
  max-width: calc(100vw - 24px);
  max-height: min(420px, var(--popover-max-h, calc(100vh - 120px - var(--lift, 0px))));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  scrollbar-width: thin;
  scrollbar-color: var(--scroll-thumb) transparent;
}
.menu::-webkit-scrollbar { width: 5px; }
.menu::-webkit-scrollbar-track { background: transparent; }
.menu::-webkit-scrollbar-thumb { background: var(--scroll-thumb); border-radius: 999px; }
.menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 34px;
  padding: 6px 10px;
  border-radius: 6px;
  text-align: left;
  transition: background-color 140ms var(--ease);
}
.menu-item:focus-visible { background: var(--hover); }
@media (hover: hover) and (pointer: fine) { .menu-item:hover { background: var(--hover); } }
.menu-item:active { background: var(--press); }
.menu-item:focus-visible { outline-offset: -2px; }
.menu-item:disabled { color: var(--disabled-ink); background: none; }
.menu hr { height: 1px; margin: 5px 8px; border: 0; background: var(--divider); }
.menu-note { margin: 0; padding: 6px 10px 8px; color: var(--muted); font-size: 12.5px; line-height: 18px; }

/* On a tint of its own: it has to be read before the content below it. */
:is(.unchecked, .menu-warning) { border-radius: 8px; background: var(--warning-bg); }
:is(.unchecked, .menu-warning) p { color: var(--warning-ink); }
.unchecked { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 0 20px 12px; padding: 8px 8px 8px 12px; }
.unchecked p { flex: 1 1 200px; margin: 0; }

/* Note of a mark ------------------------------------------------------------ */
.note {
  position: absolute;
  left: 0;
  top: 0;
  transition: opacity var(--note-in), transform var(--note-in), border-color 160ms var(--ease), box-shadow 160ms var(--ease);
}
/* The next mark takes over from the last one, which is no entrance. */
.note[data-swap] { transition: border-color 160ms var(--ease), box-shadow 160ms var(--ease); }
@starting-style { .note { opacity: 0; transform: scale(0.95); } }
.held { display: flex; align-items: center; gap: 8px; max-width: calc(100vw - 24px); padding: 6px; }
.held img { width: 36px; height: 36px; object-fit: cover; border-radius: 6px; background: var(--surface-subtle); }
.held span { min-width: 0; padding: 0 2px; }
.crop-bar { position: absolute; left: 0; top: 0; display: flex; gap: 6px; padding: 6px; }

/* Send preview --------------------------------------------------------------- */
.scrim { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--scrim); pointer-events: auto; transition: opacity var(--time) var(--ease); }
@starting-style { .scrim { opacity: 0; } }
.preview { display: flex; flex-direction: column; width: 560px; max-width: 100%; max-height: min(720px, 100%); overflow: hidden; }
.preview header { padding: 16px 20px 12px; border-bottom: 1px solid var(--divider); }
.preview h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }
.preview header p { margin: 2px 0 0; color: var(--muted); }
.preview header .recipient { color: var(--ink); overflow-wrap: anywhere; }
.recipient b { font-weight: 600; }
.field { display: flex; align-items: center; gap: 10px; margin-top: 12px; }
.select { position: relative; display: flex; flex: 1; min-width: 0; }
.select .icon { position: absolute; right: 8px; top: 7px; color: var(--muted); pointer-events: none; }
.select select { appearance: none; width: 100%; height: 34px; padding: 0 34px 0 12px; border: 1px solid var(--input-line); border-radius: 6px; background: var(--surface); transition: border-color 140ms var(--ease); }
@media (hover: hover) and (pointer: fine) { .select select:hover { border-color: var(--muted); } }
.select select:disabled { color: var(--disabled-ink); background: var(--surface-subtle); border-color: var(--line); }
.payload {
  flex: 1;
  min-height: 160px;
  padding: 12px 20px 16px;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--scroll-thumb) transparent;
}
.payload::-webkit-scrollbar { width: 5px; height: 5px; }
.payload::-webkit-scrollbar-track { background: transparent; }
.payload::-webkit-scrollbar-thumb { background: var(--scroll-thumb); border-radius: 999px; }
.payload[data-more] { mask-image: linear-gradient(#000 calc(100% - 56px), transparent); }
.payload .left-out { margin: 0 0 12px; color: var(--muted); }
.payload figure { margin: 0 0 12px; }
.payload figcaption { margin-top: 6px; color: var(--muted); font-size: 12.5px; line-height: 18px; overflow-wrap: anywhere; }
.payload img { display: block; margin: 0 auto; max-width: 100%; max-height: 300px; border-radius: 8px; background: var(--surface-subtle); }
.payload h3 { margin: 4px 0 8px; font-size: 13.5px; line-height: 20px; font-weight: 600; }
.payload .references img { width: 100%; height: 96px; object-fit: contain; }
.payload .crops { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 10px; margin-bottom: 12px; }
.payload .crops figure { margin: 0; }
.payload pre { margin: 0; padding: 12px 14px; border-radius: 8px; background: var(--surface-subtle); font: 12.5px/20px ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.payload pre.prose { font: inherit; }
.preview h2:has(.icon) { display: flex; gap: 8px; }
.preview h2 .icon { margin-top: 2px; color: var(--success); }
.preview header p { text-wrap: pretty; }
.told { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 20px; background: var(--surface-subtle); }
.told[data-tone="error"] { color: var(--danger-ink); background: var(--danger-bg); }
.told p { flex: 1 1 200px; margin: 0; }
.told .btn { background: var(--surface); color: var(--ink); }
.notice .btn { height: 28px; margin: -3px 0; }
.handoff figcaption { display: none; }
/* The buttons below the picture stay in sight: where the dialog is short, first the room that held
   the picture in place gives way, then the picture itself. */
.handoff { display: flex; flex-direction: column; min-height: 0; }
.handoff::before { content: ""; flex: 0 1000 var(--held, 0px); }
.handoff figure { flex: 0 1 auto; min-height: 0; max-height: 300px; overflow: hidden; }
.handoff img { max-height: 100%; }
.handoff .actions { flex: none; display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
.handoff .left-out { flex: none; margin: 12px 0 0; text-align: center; overflow-wrap: anywhere; }
.skeleton { border-radius: 8px; background: var(--press); animation: pulse 1.1s ease-in-out infinite alternate; }
.preview .problem { display: flex; gap: 8px; margin: 0; padding: 10px 20px; color: var(--danger-ink); background: var(--danger-bg); }
.preview footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 12px 20px 14px; border-top: 1px solid var(--divider); }
.preview footer .status { flex: 1; color: var(--muted); font-size: 12.5px; line-height: 18px; }

/* Beside its label the list has no room for the longer names of outputs. */
@media (max-width: 600px) {
  .field { flex-direction: column; align-items: stretch; gap: 6px; }
  .select { flex: none; }
}
/* A phone on its side: the content gives way, so a message above the buttons cannot push them out. */
@media (max-height: 520px) {
  .payload { min-height: 0; }
}
@media (max-width: 480px) {
  .dock { bottom: 12px; width: max-content; max-width: calc(100% - 24px); }
  .capsule {
    height: auto;
    min-height: 40px;
    flex-wrap: wrap;
    justify-content: center;
    gap: 2px;
    row-gap: 4px;
    padding: 4px 6px;
  }
  .capsule .icon-btn { width: 28px; height: 28px; }
  .capsule .btn { height: 28px; padding: 0 10px; }
  .capsule-sep { margin: 0 1px; }
  .grip { width: 20px; }
  /* Hide passive tips only; keep discard confirmation and loading status text visible. */
  .hint[data-passive] { display: none; }
  .hint:not([data-passive]) { max-width: 100%; white-space: normal; text-align: center; }
  .keys, .retake-hint { display: none; }
  .preview header, .payload, .preview footer { padding-left: 16px; padding-right: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  :host, :host([data-theme="light"]), :host([data-theme="dark"]) { --time: 1ms; }
  .bubble, .float, .note, .scrim, .resize-handle, .icon-btn, .btn, .menu-item, .arrow-flip, .inspector-copy, .select select { transition-property: opacity, background-color; }
  .pin:active .bubble { transform: none; }
  .spinner { animation-duration: 2.4s; }
  .retake-dot, .skeleton, .media[data-state="loading"]::before { animation: none; opacity: 0.7; }
}
@media (prefers-reduced-motion: reduce) {
  @starting-style { .bubble, .float, .note { transform: none; } }
}
${COMPOSER_CSS}${TRAY_CSS}`;
