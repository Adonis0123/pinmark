import { isImeKey } from './ime.js';

type Attrs = Record<string, string | number | boolean | undefined>;
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) setAttr(el, name, value);
  for (const child of children) if (child) el.append(child);
  return el;
}

/** `true` writes an empty attribute, `false` and `undefined` remove it. */
export function setAttr(el: Element, name: string, value: string | number | boolean | undefined) {
  if (value === undefined || value === false) el.removeAttribute(name);
  else el.setAttribute(name, value === true ? '' : String(value));
}

const ICONS = {
  grip: '<g fill="currentColor" stroke="none"><circle cx="7" cy="5" r="1.25"/><circle cx="13" cy="5" r="1.25"/><circle cx="7" cy="10" r="1.25"/><circle cx="13" cy="10" r="1.25"/><circle cx="7" cy="15" r="1.25"/><circle cx="13" cy="15" r="1.25"/></g>',
  comment: '<path d="M4 16V9.5a6 6 0 1 1 6 6.5H4Z"/>',
  redact:
    '<path d="M3.5 4.5h13M3.5 15.5h8"/><rect x="3" y="7.5" width="14" height="5" rx="1" fill="currentColor"/>',
  export: '<path d="M10 12.5V3.5M6.5 6.7 10 3.2l3.5 3.5M4 11.5V15a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 16 15v-3.5"/>',
  close: '<path d="m5 5 10 10M15 5 5 15"/>',
  text: '<path d="M4 5.5h12M4 10h12M4 14.5h7"/>',
  image:
    '<rect x="3.5" y="4" width="13" height="12" rx="2"/><circle cx="7.6" cy="8" r="1.2"/><path d="m4 14 3.6-3.4 2.6 2.4 2.6-2.8 3.4 3.4"/>',
  download: '<path d="M10 3.5v9M6.5 9.3 10 12.8l3.5-3.5M4 13.5V15a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 16 15v-1.5"/>',
  crop: '<path d="M6 2.8V14h11.2M2.8 6H14v11.2"/>',
  attach:
    '<path d="M16 9.4 10.2 15a3.6 3.6 0 0 1-5.1-5.1l6-5.9a2.4 2.4 0 0 1 3.4 3.4l-5.9 5.8a1.2 1.2 0 0 1-1.7-1.7l5.3-5.2"/>',
  arrowUp: '<path d="M10 15.5v-11M5.5 9 10 4.5 14.5 9"/>',
  trash: '<path d="M4 5.8h12M8 5.5V4h4v1.5M5.5 6l.7 10h7.6l.7-10M8.4 8.8v4.6M11.6 8.8v4.6"/>',
  chevron: '<path d="m6 8 4 4 4-4"/>',
  check: '<path d="m4.5 10.5 3.8 3.8 7.2-8.4"/>',
  alert: '<circle cx="10" cy="10" r="6.8"/><path d="M10 6.6v4M10 13.2v.2"/>',
  arrow: '<path d="M5 15 15 5M8.5 5H15v6.5"/>',
  flip: '<path d="M4.5 7.5h11m-3-3 3 3-3 3M15.5 12.5h-11m3-3-3 3 3 3"/>',
  camera:
    '<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h1.6l1.1-1.5h4.6L13.4 6H15a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 15 16H5a1.5 1.5 0 0 1-1.5-1.5v-7Z"/><circle cx="10" cy="10.8" r="2.5"/>',
  clock: '<circle cx="10" cy="10.5" r="6"/><path d="M10 7.2v3.5l2.3 1.4M8 3h4"/>',
  inspect:
    '<path d="m7.2 6.5-3.4 3.5 3.4 3.5M12.8 6.5l3.4 3.5-3.4 3.5M11 4.8l-2 10.4"/>',
  copy: '<rect x="7" y="7" width="9" height="9" rx="1.5"/><path d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7"/>',
  json: '<path d="M7.5 4.5c-1.4 0-2 .8-2 2v1.8c0 .9-.6 1.7-1.5 1.7.9 0 1.5.8 1.5 1.7v1.8c0 1.2.6 2 2 2M12.5 4.5c1.4 0 2 .8 2 2v1.8c0 .9.6 1.7 1.5 1.7-.9 0-1.5.8-1.5 1.7v1.8c0 1.2-.6 2-2 2"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="5" cy="10" r="1.4"/><circle cx="10" cy="10" r="1.4"/><circle cx="15" cy="10" r="1.4"/></g>',
  sun: '<circle cx="10" cy="10" r="3.2"/><path d="M10 3.2v1.6M10 15.2v1.6M3.2 10h1.6M15.2 10h1.6M5.2 5.2l1.1 1.1M13.7 13.7l1.1 1.1M14.8 5.2l-1.1 1.1M6.3 13.7l-1.1 1.1"/>',
  moon: '<path d="M14.8 12.2A5.8 5.8 0 0 1 7.8 5.2a5.8 5.8 0 1 0 7 7Z"/>',
  back: '<path d="M15.5 10h-11M9 5.5 4.5 10 9 14.5"/>',
} as const;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName): HTMLElement {
  const wrap = h('span', { class: 'icon', 'aria-hidden': 'true' });
  // Constant markup from the table above, never user or page data.
  wrap.innerHTML = `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return wrap;
}

export function iconButton(name: IconName, label: string, attrs: Attrs = {}): HTMLButtonElement {
  return h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, ...attrs }, icon(name));
}

const FOCUSABLE = 'button:not([disabled]), textarea, select, [tabindex="0"]';

export function focusables(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.closest('[hidden], dialog:not([open])') === null,
  );
}

/** Keeps Tab inside `root`. Returns true when it moved the focus. */
export function wrapTab(event: KeyboardEvent, root: ParentNode, active: Element | null): boolean {
  // Input methods use Tab to go through their candidates.
  if (event.key !== 'Tab' || isImeKey(event)) return false;
  const all = focusables(root);
  const first = all[0];
  const last = all.at(-1);
  if (!first || !last) return false;
  const inside = active !== null && all.includes(active as HTMLElement);
  const leaving = event.shiftKey ? active === first : active === last;
  if (inside && !leaving) return false;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
  return true;
}
