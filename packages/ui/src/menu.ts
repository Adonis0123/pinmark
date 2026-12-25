import type { IconName } from './dom.js';
import { h, icon } from './dom.js';

export type MenuItem = {
  icon: IconName;
  label: string;
  disabled: boolean;
  /** Runs synchronously inside the click, so it may start a clipboard write. */
  run(): void;
};

export function createMenu(options: {
  label: string;
  groups: MenuItem[][];
  note: string | null;
  /** Shown above everything, with the one thing to do about it. */
  warning: { text: string; item: MenuItem } | null;
  signal: AbortSignal;
}): HTMLElement {
  const { signal } = options;
  const menu = h('div', { class: 'menu float', role: 'menu', 'aria-label': options.label });
  const buttonFor = (item: MenuItem) => {
    const button = h(
      'button',
      { type: 'button', class: 'menu-item', role: 'menuitem', disabled: item.disabled },
      icon(item.icon),
      item.label,
    );
    button.addEventListener('click', () => item.run(), { signal });
    return button;
  };
  const { warning } = options;
  if (warning) {
    const text = h('p', { class: 'menu-note' }, warning.text);
    menu.append(h('div', { class: 'menu-warning' }, text, buttonFor(warning.item)), h('hr'));
  }
  options.groups.forEach((group, index) => {
    if (index > 0) menu.append(h('hr'));
    menu.append(...group.map(buttonFor));
  });
  if (options.note !== null) menu.append(h('p', { class: 'menu-note' }, options.note));

  menu.addEventListener(
    'keydown',
    (event) => {
      const items = [...menu.querySelectorAll<HTMLButtonElement>('.menu-item:not([disabled])')];
      const at = items.findIndex((item) => item.matches(':focus'));
      const next = {
        ArrowDown: (at + 1) % items.length,
        ArrowUp: at <= 0 ? items.length - 1 : at - 1,
        Home: 0,
        End: items.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      items[next]?.focus();
    },
    { signal },
  );
  return menu;
}
