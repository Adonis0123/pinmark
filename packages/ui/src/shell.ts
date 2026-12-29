import { TAG_NAME, trackLayer } from './layers.js';
import { CSS } from './styles.js';
import type { ResolvedTheme, ThemeOption } from './theme.js';
import { applyTheme } from './theme.js';

type HostElement = HTMLElement & { onDetached?: (() => void) | undefined };

function defineElement(): void {
  // Content scripts run in a world where `customElements` is null. An undefined element with a
  // valid custom name still accepts a shadow root there.
  const registry = globalThis.customElements as CustomElementRegistry | null | undefined;
  if (!registry || registry.get(TAG_NAME)) return;
  registry.define(
    TAG_NAME,
    class extends HTMLElement {
      onDetached: (() => void) | undefined;
      disconnectedCallback() {
        // Moving the node also fires this, so check again once the move is done.
        queueMicrotask(() => {
          if (!this.isConnected) this.onDetached?.();
        });
      }
    },
  );
}

/** Inline and important, because page rules such as `* { ... }` beat `:host`. */
const HOST_STYLE: Record<string, string> = {
  all: 'initial',
  display: 'block',
  position: 'fixed',
  inset: '0',
  width: 'auto',
  height: 'auto',
  'max-width': 'none',
  'max-height': 'none',
  margin: '0',
  padding: '0',
  border: '0',
  background: 'transparent',
  overflow: 'visible',
  opacity: '1',
  transform: 'none',
  'z-index': '2147483647',
};

/** Events the surrounding page must not react to. `focusin` stays visible for focus traps. */
const ISOLATED_EVENTS = [
  'click',
  'dblclick',
  'contextmenu',
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'touchstart',
  'touchend',
  'keydown',
  'keyup',
  'keypress',
  'copy',
  'cut',
  'paste',
  'dragenter',
  'dragover',
  'dragleave',
  'drop',
];

export type ShellOptions = {
  theme?: ThemeOption;
  onThemeChange?: (resolved: ResolvedTheme) => void;
};

export type Shell = {
  host: HostElement;
  root: ShadowRoot;
  /** Parent for everything visible. */
  ui: HTMLElement;
  /** Aborted by `remove()`. Attach every listener with it. */
  signal: AbortSignal;
  /** Switches the host `data-theme` attribute (and `prefers-color-scheme` watcher for `'auto'`). */
  setTheme(theme: ThemeOption): ResolvedTheme;
  remove(): void;
};

function isInsideHost(node: EventTarget | null, host: HTMLElement, root: ShadowRoot): boolean {
  if (!(node instanceof Node)) return false;
  return node === host || node === root || host.contains(node) || root.contains(node);
}

export function createShell(
  container: HTMLElement | ShadowRoot,
  layout: 'fullscreen' | 'inline' = 'fullscreen',
  options?: ShellOptions,
): Shell {
  defineElement();
  const host = document.createElement(TAG_NAME) as HostElement;
  host.dataset.layout = layout;
  for (const [name, value] of Object.entries(HOST_STYLE)) {
    host.style.setProperty(name, value, 'important');
  }
  host.style.setProperty('pointer-events', layout === 'inline' ? 'none' : 'auto', 'important');

  const root = host.attachShadow({ mode: 'open' });
  try {
    // Constructed sheets are exempt from the page's `style-src` policy, `<style>` is not.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = CSS;
    root.append(style);
  }

  const ui = document.createElement('div');
  ui.className = 'ui';
  root.append(ui);

  const life = new AbortController();
  const { signal } = life;
  applyTheme(host, options?.theme ?? 'light', signal, options?.onThemeChange);
  for (const type of ISOLATED_EVENTS) {
    host.addEventListener(type, (event) => event.stopPropagation(), { signal });
  }

  if (layout === 'fullscreen') {
    // Shield fullscreen shadow inputs from host modal focus traps (Radix, MUI, Antd) that
    // intercept focusout on document/window and pull focus back into an underlying dialog.
    window.addEventListener(
      'focusout',
      (event) => {
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
        const fromInside =
          isInsideHost(event.target, host, root) || path.includes(host) || path.includes(root);
        if (!fromInside) return;
        const next = event.relatedTarget;
        const leavingToOutside =
          next !== null ? !isInsideHost(next, host, root) : document.hasFocus();
        if (!leavingToOutside) return;
        event.stopPropagation();
        event.stopImmediatePropagation();
      },
      { capture: true, signal },
    );
  }

  container.append(host);
  trackLayer(host, signal);
  if (typeof host.showPopover === 'function') {
    // The top layer escapes `transform`, `overflow` and stacking of the container, which matters
    // when the container is a dialog.
    host.setAttribute('popover', 'manual');
    try {
      host.showPopover();
    } catch {
      host.removeAttribute('popover');
    }
  }
  return {
    host,
    root,
    ui,
    signal,
    setTheme: (theme) => applyTheme(host, theme, signal, options?.onThemeChange),
    remove: () => {
      life.abort();
      host.onDetached = undefined;
      host.remove();
    },
  };
}
