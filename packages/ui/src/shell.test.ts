import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHoverHighlight } from './hover-highlight.js';
import { deepActiveElement } from './layers.js';
import { createShell } from './shell.js';
import { applyTheme, resolveTheme } from './theme.js';

function stubMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mql = {
    get matches() {
      return matches;
    },
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: vi.fn((type: string, cb: (event: MediaQueryListEvent) => void, opts?: AddEventListenerOptions) => {
      if (type !== 'change') return;
      listeners.add(cb);
      opts?.signal?.addEventListener('abort', () => listeners.delete(cb), { once: true });
    }),
    removeEventListener: vi.fn((_type: string, cb: (event: MediaQueryListEvent) => void) => {
      listeners.delete(cb);
    }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  };
  vi.stubGlobal('matchMedia', vi.fn(() => mql));
  return {
    mql,
    listeners,
    setDark(next: boolean) {
      matches = next;
      const event = { matches: next, media: mql.media } as MediaQueryListEvent;
      for (const listener of [...listeners]) listener(event);
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('theme', () => {
  it('resolves and applies light and dark themes explicitly', () => {
    const host = document.createElement('div');
    expect(resolveTheme('light')).toBe('light');
    expect(resolveTheme('dark')).toBe('dark');

    expect(applyTheme(host, 'dark')).toBe('dark');
    expect(host.dataset.theme).toBe('dark');

    expect(applyTheme(host, 'light')).toBe('light');
    expect(host.dataset.theme).toBe('light');
  });

  it('tracks prefers-color-scheme in auto mode and stops watching on abort or override', () => {
    const media = stubMatchMedia(true);
    const host = document.createElement('div');
    const life = new AbortController();

    expect(applyTheme(host, 'auto', life.signal)).toBe('dark');
    expect(host.dataset.theme).toBe('dark');
    expect(media.listeners.size).toBe(1);

    media.setDark(false);
    expect(host.dataset.theme).toBe('light');

    media.setDark(true);
    expect(host.dataset.theme).toBe('dark');

    // Overriding with explicit theme cleans up the previous auto listener.
    expect(applyTheme(host, 'light', life.signal)).toBe('light');
    expect(media.listeners.size).toBe(0);
    media.setDark(true);
    expect(host.dataset.theme).toBe('light');

    // Re-enabling auto and aborting signal removes watcher.
    applyTheme(host, 'auto', life.signal);
    expect(media.listeners.size).toBe(1);
    life.abort();
    expect(media.listeners.size).toBe(0);
  });
});

describe('deepActiveElement', () => {
  it('traverses nested open shadow roots to the actually focused element', () => {
    const outerHost = document.createElement('div');
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('div');
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    const input = document.createElement('input');
    innerRoot.append(input);
    outerRoot.append(innerHost);
    document.body.append(outerHost);

    input.focus();
    expect(deepActiveElement()).toBe(input);
    expect(deepActiveElement(outerRoot)).toBe(input);
  });
});

describe('createShell focus-trap shield', () => {
  it('defaults to fullscreen layout and shields focusout leaving the shadow root', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const shell = createShell(document.body);
    expect(shell.host.dataset.layout).toBe('fullscreen');
    expect(shell.host.dataset.theme).toBe('light');

    const input = document.createElement('textarea');
    const innerBtn = document.createElement('button');
    shell.ui.append(input, innerBtn);
    const hostModalBtn = document.createElement('button');
    document.body.append(hostModalBtn);

    const hostTrap = vi.fn();
    document.addEventListener('focusout', hostTrap, { capture: true });
    document.addEventListener('focusout', hostTrap);

    // Leaving shadow root to host page is shielded.
    input.dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: hostModalBtn }),
    );
    expect(hostTrap).not.toHaveBeenCalled();

    // Leaving shadow root to null while window has focus is also shielded.
    input.dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: null }),
    );
    expect(hostTrap).not.toHaveBeenCalled();

    // Focusout on host elements outside the shell is NOT blocked.
    hostModalBtn.dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: document.body }),
    );
    expect(hostTrap).toHaveBeenCalled();

    // When the browser window itself blurs (document.hasFocus() === false), null relatedTarget passes.
    hostTrap.mockClear();
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    input.dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: null }),
    );
    expect(hostTrap).toHaveBeenCalled();

    document.removeEventListener('focusout', hostTrap, { capture: true });
    document.removeEventListener('focusout', hostTrap);
    shell.remove();
  });

  it('leaves inline mode untouched without a fullscreen focusout shield', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const shell = createShell(document.body, 'inline', { theme: 'dark' });
    expect(shell.host.dataset.layout).toBe('inline');
    expect(shell.host.dataset.theme).toBe('dark');

    const input = document.createElement('textarea');
    shell.ui.append(input);
    const hostBtn = document.createElement('button');
    document.body.append(hostBtn);

    const hostListener = vi.fn();
    document.addEventListener('focusout', hostListener);

    input.dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: hostBtn }),
    );
    expect(hostListener).toHaveBeenCalledTimes(1);

    shell.setTheme('light');
    expect(shell.host.dataset.theme).toBe('light');

    document.removeEventListener('focusout', hostListener);
    shell.remove();
  });
});

describe('createHoverHighlight', () => {
  it('throttles pointermove via rAF, renders tag/size pill, and supports Alt-key bypass', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const life = new AbortController();
    const resolveTarget = vi.fn((point: { x: number; y: number }) => ({
      rect: { x: point.x, y: point.y, w: 120, h: 40 },
      tagName: 'BUTTON',
      label: 'button.primary',
    }));

    const hover = createHoverHighlight({ resolveTarget, signal: life.signal });
    document.body.append(hover.el);
    expect(hover.el.hidden).toBe(true);
    expect(hover.currentTarget()).toBeNull();

    // Multiple rapid pointermoves coalesce into a single rAF evaluation.
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 10, clientY: 20 }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 50, clientY: 80 }));
    expect(frames).toHaveLength(1);
    expect(resolveTarget).not.toHaveBeenCalled();

    frames.shift()!(16);
    expect(resolveTarget).toHaveBeenCalledTimes(1);
    expect(resolveTarget).toHaveBeenCalledWith({ x: 50, y: 80 });
    expect(hover.el.hidden).toBe(false);
    expect(hover.el.textContent).toBe('button.primary · 120×40');
    expect(hover.currentTarget()?.rect).toEqual({ x: 50, y: 80, w: 120, h: 40 });

    // Holding Alt immediately hides highlight and clears currentTarget().
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
    expect(hover.el.hidden).toBe(true);
    expect(hover.currentTarget()).toBeNull();

    // Pointermove while Alt is held stays bypassed.
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 60, clientY: 90, altKey: true }));
    expect(frames).toHaveLength(0);
    expect(hover.currentTarget()).toBeNull();

    // Releasing Alt schedules re-highlight at the last cursor position.
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', altKey: false }));
    expect(frames).toHaveLength(1);
    frames.shift()!(32);
    expect(hover.el.hidden).toBe(false);
    expect(hover.currentTarget()?.rect).toEqual({ x: 60, y: 90, w: 120, h: 40 });

    life.abort();
    expect(hover.el.isConnected).toBe(false);
  });
});
