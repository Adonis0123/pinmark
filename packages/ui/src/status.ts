import type { MediaLayout } from '@ua/core';
import { computeRenderedMediaRect } from '@ua/core';
import { h, icon, iconButton } from './dom.js';
import { isEventFor } from './layers.js';
import type { Size } from './layout.js';
import { mediaStage } from './layout.js';
import type { LanguageOption } from './options.js';
import { createShell } from './shell.js';
import { stringsFor } from './strings.js';
import type { ResolvedTheme, ThemeOption } from './theme.js';

export type AnnotatorStatusOptions = {
  /** `inline` shows the capsule only and leaves the page visible. */
  layout?: 'fullscreen' | 'inline';
  /** Visual color theme. Default: `'light'`. */
  theme?: ThemeOption;
  /** Expected image size, so that the placeholder sits where the image will appear. */
  mediaSize?: { w: number; h: number };
  /** Default: `auto`, the language of the browser. */
  language?: LanguageOption;
  onCancel(): void;
  onRetry(): void;
};

export type AnnotatorStatusHandle = {
  /** Replaces the progress view. Without `canRetry` only closing is offered. Default: true. */
  fail(message: string, options?: { canRetry?: boolean }): void;
  /** Updates the active theme while the status shell is mounted. */
  setTheme(theme: ThemeOption): ResolvedTheme;
  destroy(): void;
};

function placeholderLayout(size: Size): MediaLayout | null {
  const contentBox = mediaStage({ w: window.innerWidth, h: window.innerHeight });
  if (!contentBox || !(size.w > 0 && size.h > 0)) return null;
  return { contentBox, naturalW: size.w, naturalH: size.h, objectFit: 'contain' };
}

/** Stand-in while there is no frame to annotate yet, or when capturing one failed. */
export function mountAnnotatorStatus(
  container: HTMLElement | ShadowRoot,
  options: AnnotatorStatusOptions,
): AnnotatorStatusHandle {
  const mode = options.layout ?? 'fullscreen';
  const { ui, host, signal, setTheme, remove } = createShell(
    container,
    mode,
    options.theme !== undefined ? { theme: options.theme } : undefined,
  );
  const strings = stringsFor(options.language);
  ui.lang = strings.locale;
  const media = h('div', { class: 'media', 'data-state': 'loading', 'aria-hidden': 'true' });
  const text = h('span', { class: 'hint' }, strings.hints.loading.wide);
  const live = h('div', { class: 'above', role: 'status' });
  const retry = h('button', { type: 'button', class: 'btn primary', hidden: true }, strings.opening.retry);
  const close = iconButton('close', strings.toolbar.close);
  retry.addEventListener('click', () => options.onRetry(), { signal });
  close.addEventListener('click', () => options.onCancel(), { signal });
  const spinner = h('span', { class: 'spinner', 'aria-hidden': 'true' });
  const bar = h(
    'div',
    { class: 'capsule', role: 'group', 'aria-label': strings.opening.name, tabindex: -1 },
    spinner,
    text,
    retry,
    close,
  );
  if (mode === 'fullscreen') ui.append(h('div', { class: 'backdrop' }), media);
  ui.append(h('div', { class: 'dock' }, live, bar));

  const place = () => {
    const layout = placeholderLayout(options.mediaSize ?? { w: 4, h: 3 });
    media.hidden = layout === null;
    if (!layout) return;
    const rect = computeRenderedMediaRect(layout);
    Object.assign(media.style, {
      left: `${rect.x}px`,
      top: `${rect.y}px`,
      width: `${rect.w}px`,
      height: `${rect.h}px`,
    });
  };
  place();
  window.addEventListener('resize', place, { signal });
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || !isEventFor(host, event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      options.onCancel();
    },
    { capture: true, signal },
  );
  host.onDetached = () => options.onCancel();
  // The bar itself, so that a mouse user does not get a focus ring on the close button.
  if (mode === 'fullscreen') bar.focus({ preventScroll: true });
  return {
    fail: (message, { canRetry = true } = {}) => {
      media.remove();
      spinner.hidden = true;
      text.textContent = strings.hints.noImage.wide;
      retry.hidden = !canRetry;
      live.replaceChildren(
        h('div', { class: 'notice float', 'data-tone': 'error' }, icon('alert'), h('p', {}, message)),
      );
    },
    setTheme,
    destroy: remove,
  };
}
