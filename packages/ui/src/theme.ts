export type ThemeOption = 'light' | 'dark' | 'auto';
export type ResolvedTheme = 'light' | 'dark';

const DARK_MEDIA = '(prefers-color-scheme: dark)';
const watchers = new WeakMap<HTMLElement, AbortController>();

function prefersDark(): boolean {
  return typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(DARK_MEDIA).matches;
}

/** Resolves `'light' | 'dark' | 'auto'` into a concrete `'light' | 'dark'` theme. */
export function resolveTheme(theme: ThemeOption = 'light'): ResolvedTheme {
  if (theme === 'dark' || theme === 'light') return theme;
  return prefersDark() ? 'dark' : 'light';
}

/**
 * Sets `data-theme="light" | "dark"` on `host` and watches `prefers-color-scheme` while `theme`
 * is `'auto'`. Calling again on the same host replaces any previous auto watcher.
 */
export function applyTheme(
  host: HTMLElement,
  theme: ThemeOption = 'light',
  signal?: AbortSignal,
  onChange?: (resolved: ResolvedTheme) => void,
): ResolvedTheme {
  watchers.get(host)?.abort();
  watchers.delete(host);

  const resolved = resolveTheme(theme);
  host.dataset.theme = resolved;

  if (theme !== 'auto' || signal?.aborted || typeof globalThis.matchMedia !== 'function') {
    return resolved;
  }

  const media = globalThis.matchMedia(DARK_MEDIA);
  const local = new AbortController();
  watchers.set(host, local);
  const cleanup = () => {
    local.abort();
    if (watchers.get(host) === local) watchers.delete(host);
  };
  signal?.addEventListener('abort', cleanup, { once: true });

  const handleChange = (event: MediaQueryListEvent) => {
    const next: ResolvedTheme = event.matches ? 'dark' : 'light';
    host.dataset.theme = next;
    onChange?.(next);
  };
  if (typeof media.addEventListener === 'function') {
    media.addEventListener('change', handleChange, { signal: local.signal });
  } else if (typeof media.addListener === 'function') {
    media.addListener(handleChange);
    local.signal.addEventListener('abort', () => media.removeListener(handleChange), { once: true });
  }

  return resolved;
}
