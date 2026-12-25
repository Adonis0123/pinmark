import { COMPOSER_CSS } from './composer-styles.js';
import { TRAY_CSS } from './tray-styles.js';

/** Times and easing are shared on purpose. */
export const CSS = `
:host {
  --blue: #2563eb;
  --blue-hover: #1d4ed8;
  --blue-press: #1e40af;
  --blue-idle: #a9c4f5;
  --blue-tint: #e8effd;
  --ink: #0d0d0d;
  --muted: #6b6b6b;
  --hover: #f2f2f2;
  --press: #e6e6e6;
  --line: #ececec;
  --danger: #c62828;
  --float: 0 0 1px rgb(0 0 0 / 0.22), 0 4px 16px rgb(0 0 0 / 0.1);
  --ease: cubic-bezier(0.2, 0.8, 0.3, 1);
  --time: 160ms;
  --note-in: 140ms cubic-bezier(0.23, 1, 0.32, 1);
}
/* The host resets everything inline, so inherited properties start here. */
.ui {
  display: contents;
  font: 400 14px/20px ui-sans-serif, -apple-system, system-ui, "Segoe UI", Helvetica, Arial, sans-serif;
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
::selection { background: #bcd2fb; }
.icon { display: inline-flex; flex: none; }

/* Media ------------------------------------------------------------------ */
.backdrop { position: absolute; inset: 0; background: #fcfcfc; }
.media {
  position: absolute;
  border-radius: 14px;
  background: #f0f0f0;
  box-shadow: 0 0 1px rgb(0 0 0 / 0.18), 0 6px 20px rgb(0 0 0 / 0.07);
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
  background: #e4e4e4;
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
.marks[data-passive] .pin { pointer-events: none; }
.bubble {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  background: var(--blue);
  border: 1.5px solid #ffffff;
  border-radius: 50% 50% 50% 3px;
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.2);
  color: #ffffff;
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  transform-origin: 0 100%;
  /* In step with the note beside it. */
  transition: transform var(--note-in), opacity var(--note-in), background-color 120ms linear;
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
  padding: 5px 10px;
  border-radius: 12px;
  background: #ffffff;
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
.pin[data-selected] .bubble { background: var(--blue); box-shadow: 0 0 0 3px rgb(37 99 235 / 0.35), 0 1px 3px rgb(0 0 0 / 0.2); }
@starting-style { .bubble { transform: scale(0.85); opacity: 0; } }
.box, .drag {
  position: absolute;
  left: 0;
  top: 0;
  border: 2px solid var(--blue);
  border-radius: 3px;
  background: rgb(37 99 235 / 0.03);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.85), inset 0 0 0 1px rgb(255 255 255 / 0.5);
}
.box[data-selected] { background: rgb(37 99 235 / 0.1); }
.mask, .drag[data-tool="redact"] {
  position: absolute;
  left: 0;
  top: 0;
  border: 0;
  border-radius: 0;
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
  border-radius: 50%;
  background: #ffffff;
  color: var(--ink);
  pointer-events: auto;
  box-shadow: 0 1px 4px rgb(0 0 0 / 0.4);
}
@media (hover: hover) and (pointer: fine) { .mask .icon-btn:hover { background: #ffe9e9; color: var(--danger); } }
.crop-clip { position: absolute; overflow: hidden; }
:host([data-rounded]) .crop-clip { border-radius: 14px; }
.crop {
  position: absolute;
  left: 0;
  top: 0;
  outline: 2px solid #ffffff;
  outline-offset: -1px;
  box-shadow: 0 0 0 9999px rgb(0 0 0 / 0.5);
}
.drag[data-tool="crop"] { background: rgb(255 255 255 / 0.15); }

/* Floating surfaces: menu, preview, notice share one entrance. ---- */
.float {
  background: #ffffff;
  border-radius: 14px;
  box-shadow: var(--float);
  pointer-events: auto;
  transition: opacity var(--time) var(--ease), transform var(--time) var(--ease);
}
@starting-style { .float { opacity: 0; transform: translateY(6px); } }

.icon-btn {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  color: var(--ink);
  transition: background-color 120ms linear, color 120ms linear;
}
@media (hover: hover) and (pointer: fine) { .icon-btn:hover { background: var(--hover); } }
.icon-btn:active { background: var(--press); }
.icon-btn[aria-pressed="true"], .icon-btn[aria-expanded="true"] { background: var(--blue-tint); color: var(--blue); }
@media (hover: hover) and (pointer: fine) { .icon-btn[aria-pressed="true"]:hover, .icon-btn[aria-expanded="true"]:hover { background: #d9e5fc; } }
.icon-btn:disabled { color: #b4b4b4; background: none; }
.btn {
  flex: none;
  height: 32px;
  padding: 0 13px;
  border-radius: 9px;
  font-weight: 500;
  white-space: nowrap;
  background: #f0f0f0;
  transition: background-color 120ms linear;
}
@media (hover: hover) and (pointer: fine) { .btn:hover { background: #e6e6e6; } }
.btn:active { background: #dadada; }
.btn:disabled { color: #9b9b9b; background: #f4f4f4; }
.btn.primary { background: var(--blue); color: #ffffff; }
@media (hover: hover) and (pointer: fine) { .btn.primary:hover { background: var(--blue-hover); } }
.btn.primary:active { background: var(--blue-press); }
.btn.primary:disabled { background: var(--blue-idle); color: #ffffff; }
.btn.danger { background: #fdecec; color: var(--danger); }
@media (hover: hover) and (pointer: fine) { .btn.danger:hover { background: #fbdcdc; } }
.btn.danger:active { background: #f8cccc; }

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
  gap: 4px;
  height: 44px;
  padding: 0 6px 0 4px;
  background: #ffffff;
  border-radius: 14px;
  box-shadow: 0 2px 14px rgb(0 0 0 / 0.1);
  pointer-events: auto;
}
.grip { width: 24px; color: #5d5d5d; cursor: grab; touch-action: none; }
.grip:active { cursor: grabbing; }
/* As wide as its longest text, so that the bar stays as it is when that changes. */
.hint::after { content: attr(data-longest); display: block; height: 0; overflow: hidden; visibility: hidden; }
.hint { flex: 1 1 auto; min-width: 0; padding: 0 8px 0 6px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.keys { flex: none; padding-right: 8px; color: var(--muted); font-size: 13px; white-space: nowrap; }
kbd { padding: 1px 5px; border-radius: 5px; background: #f0f0f0; color: #3d3d3d; font: inherit; font-size: 12px; }
.capsule .btn.primary { margin: 0 2px; }
.above { position: absolute; left: 0; right: 0; bottom: calc(100% + 10px + var(--lift, 0px)); display: flex; flex-direction: column; align-items: center; gap: 8px; }

.notice { display: flex; align-items: flex-start; gap: 8px; width: max-content; max-width: min(400px, calc(100vw - 24px)); padding: 9px 10px 9px 12px; }
.notice p { margin: 0; padding: 1px 4px 1px 0; }
.notice[data-tone="error"] > .icon { color: var(--danger); }
.hint[data-cut] { opacity: 0; }
.notice[data-tone="success"] > .icon { color: #14804a; }
.notice .icon-btn { width: 22px; height: 22px; border-radius: 6px; color: var(--muted); }
.notice .icon-btn svg { width: 14px; height: 14px; }
.spinner {
  flex: none;
  width: 16px;
  height: 16px;
  margin: 2px;
  border-radius: 50%;
  border: 2px solid #d5e1fa;
  border-top-color: var(--blue);
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(1turn); } }

.menu { width: 296px; max-width: calc(100vw - 24px); padding: 6px; }
.menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: 9px;
  text-align: left;
  transition: background-color 120ms linear;
}
.menu-item:focus-visible { background: var(--hover); }
@media (hover: hover) and (pointer: fine) { .menu-item:hover { background: var(--hover); } }
.menu-item:active { background: var(--press); }
.menu-item:focus-visible { outline-offset: -2px; }
.menu-item:disabled { color: #9b9b9b; background: none; }
.menu hr { height: 1px; margin: 6px 10px; border: 0; background: var(--line); }
.menu-note { margin: 0; padding: 6px 10px 8px; color: var(--muted); font-size: 13px; line-height: 18px; }

/* On a tint of its own: it has to be read before the content below it. */
:is(.unchecked, .menu-warning) { border-radius: 10px; background: #fdf6e7; }
:is(.unchecked, .menu-warning) p { color: #5c430f; }
.unchecked { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 0 20px 12px; padding: 8px 8px 8px 12px; }
.unchecked p { flex: 1 1 200px; margin: 0; }

/* Note of a mark ------------------------------------------------------------ */
.note {
  position: absolute;
  left: 0;
  top: 0;
  transition: opacity var(--note-in), transform var(--note-in);
}
/* The next mark takes over from the last one, which is no entrance. */
.note[data-swap] { transition: none; }
@starting-style { .note { opacity: 0; transform: scale(0.95); } }
.held { display: flex; align-items: center; gap: 8px; max-width: calc(100vw - 24px); padding: 6px; }
.held img { width: 36px; height: 36px; object-fit: cover; border-radius: 8px; background: #ececec; }
.held span { min-width: 0; padding: 0 2px; }
.crop-bar { position: absolute; left: 0; top: 0; display: flex; gap: 6px; padding: 6px; }

/* Send preview --------------------------------------------------------------- */
.scrim { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgb(0 0 0 / 0.32); pointer-events: auto; transition: opacity var(--time) var(--ease); }
@starting-style { .scrim { opacity: 0; } }
.preview { display: flex; flex-direction: column; width: 560px; max-width: 100%; max-height: min(720px, 100%); overflow: hidden; }
.preview header { padding: 18px 20px 12px; }
.preview h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }
.preview header p { margin: 2px 0 0; color: var(--muted); }
.preview header .recipient { color: var(--ink); overflow-wrap: anywhere; }
.recipient b { font-weight: 600; }
.field { display: flex; align-items: center; gap: 10px; margin-top: 12px; }
.select { position: relative; display: flex; flex: 1; min-width: 0; }
.select .icon { position: absolute; right: 8px; top: 7px; color: var(--muted); pointer-events: none; }
.select select { appearance: none; width: 100%; height: 34px; padding: 0 34px 0 12px; border: 1px solid #d9d9d9; border-radius: 9px; background: #ffffff; }
@media (hover: hover) and (pointer: fine) { .select select:hover { border-color: #b8b8b8; } }
.select select:disabled { color: #9b9b9b; background: #f7f7f7; border-color: #e4e4e4; }
.payload { flex: 1; min-height: 160px; padding: 4px 20px 16px; overflow: auto; overscroll-behavior: contain; }
.payload[data-more] { mask-image: linear-gradient(#000 calc(100% - 56px), transparent); }
.payload .left-out { margin: 0 0 12px; color: var(--muted); }
.payload figure { margin: 0 0 12px; }
.payload figcaption { margin-top: 6px; color: var(--muted); font-size: 13px; line-height: 18px; overflow-wrap: anywhere; }
.payload img { display: block; margin: 0 auto; max-width: 100%; max-height: 300px; border-radius: 10px; background: #f4f4f4; }
.payload h3 { margin: 4px 0 8px; font-size: 14px; line-height: 20px; font-weight: 600; }
.payload .references img { width: 100%; height: 96px; object-fit: contain; }
.payload .crops { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 10px; margin-bottom: 12px; }
.payload .crops figure { margin: 0; }
.payload pre { margin: 0; padding: 12px 14px; border-radius: 10px; background: #f4f4f4; font: 13px/20px ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.payload pre.prose { font: inherit; }
.preview h2:has(.icon) { display: flex; gap: 8px; }
.preview h2 .icon { margin-top: 2px; color: #14804a; }
.preview header p { text-wrap: pretty; }
.told { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 20px; background: #f4f4f4; }
.told[data-tone="error"] { color: #8e1f1f; background: #fdf1f1; }
.told p { flex: 1 1 200px; margin: 0; }
.told .btn { background: #ffffff; color: var(--ink); }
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
.skeleton { border-radius: 10px; background: #e4e4e4; animation: pulse 1.1s ease-in-out infinite alternate; }
.preview .problem { display: flex; gap: 8px; margin: 0; padding: 10px 20px; color: #8e1f1f; background: #fdf1f1; }
.preview footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 12px 20px 16px; }
.preview footer .status { flex: 1; color: var(--muted); font-size: 13px; line-height: 18px; }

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
  .dock { bottom: 12px; width: calc(100% - 24px); }
  .capsule { gap: 2px; padding-right: 4px; }
  .grip { width: 20px; }
  .hint { padding: 0 0 0 2px; font-size: 13px; }
  .keys { display: none; }
  .capsule .btn.primary { padding: 0 11px; }
  .preview header, .payload, .preview footer { padding-left: 16px; padding-right: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  :host { --time: 1ms; }
  .bubble, .float, .note, .scrim { transition-property: opacity, background-color; }
  .pin:active .bubble { transform: none; }
  .spinner { animation-duration: 2.4s; }
  .skeleton, .media[data-state="loading"]::before { animation: none; opacity: 0.6; }
}
@media (prefers-reduced-motion: reduce) {
  @starting-style { .bubble, .float, .note { transform: none; } }
}
${COMPOSER_CSS}${TRAY_CSS}`;
