import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRetakeBar } from './retake.js';
import { stringsFor } from './strings.js';

const byAction = (root: HTMLElement, action: string) =>
  root.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('createRetakeBar', () => {
  it('renders the 3-button idle bar and optional engine switch overflow menu', () => {
    const life = new AbortController();
    const onCapture = vi.fn();
    const onBack = vi.fn();
    const onEngineChange = vi.fn();

    const bar = createRetakeBar({
      strings: stringsFor('en'),
      signal: life.signal,
      engine: 'display-media',
      engines: ['display-media', 'snapdom'],
      onCapture,
      onBack,
      onEngineChange,
    });
    document.body.append(bar.el);

    expect(bar.getState()).toBe('idle');
    expect(byAction(bar.el, 'capture')?.textContent).toBe('Capture now');
    expect(byAction(bar.el, 'delay')?.textContent).toBe('5s delay');
    expect(byAction(bar.el, 'back')?.textContent).toBe('Back');
    expect(byAction(bar.el, 'cancel')?.hidden).toBe(true);
    expect(bar.el.querySelector('.retake-countdown')?.hasAttribute('hidden')).toBe(true);

    // Open overflow engine menu and switch to Page DOM capture.
    byAction(bar.el, 'engine')!.click();
    const snapdomBtn = bar.el.querySelector<HTMLButtonElement>('[data-engine="snapdom"]');
    expect(snapdomBtn?.textContent).toBe('Page DOM capture');
    snapdomBtn!.click();
    expect(onEngineChange).toHaveBeenCalledWith('snapdom');
    expect(bar.getEngine()).toBe('snapdom');

    byAction(bar.el, 'capture')!.click();
    expect(onCapture).toHaveBeenCalledWith('snapdom');

    byAction(bar.el, 'back')!.click();
    expect(onBack).toHaveBeenCalledTimes(1);

    life.abort();
  });

  it('transitions to minimalist ticking state (Ns + Cancel only) and captures at 0', () => {
    const life = new AbortController();
    const onCapture = vi.fn();
    const onBack = vi.fn();

    const bar = createRetakeBar({
      strings: stringsFor('en'),
      signal: life.signal,
      onCapture,
      onBack,
    });
    document.body.append(bar.el);

    byAction(bar.el, 'delay')!.click();
    expect(bar.getState()).toBe('counting');
    expect(bar.getRemaining()).toBe(5);
    expect(byAction(bar.el, 'capture')?.hidden).toBe(true);
    expect(byAction(bar.el, 'delay')?.hidden).toBe(true);
    expect(byAction(bar.el, 'back')?.hidden).toBe(true);
    expect(byAction(bar.el, 'cancel')?.hidden).toBe(false);
    expect(bar.el.querySelector('.retake-seconds')?.textContent).toBe('5s');

    vi.advanceTimersByTime(1000);
    expect(bar.el.querySelector('.retake-seconds')?.textContent).toBe('4s');
    vi.advanceTimersByTime(3000);
    expect(bar.el.querySelector('.retake-seconds')?.textContent).toBe('1s');
    expect(onCapture).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(onCapture).toHaveBeenCalledTimes(1);
    expect(bar.getState()).toBe('idle');

    // Cancel via button or Escape returns to idle without capturing.
    onCapture.mockClear();
    byAction(bar.el, 'delay')!.click();
    expect(bar.getState()).toBe('counting');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(bar.getState()).toBe('idle');
    expect(onBack).not.toHaveBeenCalled();
    vi.advanceTimersByTime(6000);
    expect(onCapture).not.toHaveBeenCalled();

    life.abort();
  });

  it('swallows Space on window capture keydown/keyup while skipping editable inputs and IME', () => {
    const life = new AbortController();
    const onCapture = vi.fn();
    const bar = createRetakeBar({
      strings: stringsFor('en'),
      signal: life.signal,
      onCapture,
      onBack: vi.fn(),
    });
    document.body.append(bar.el);

    const hostBtn = document.createElement('button');
    const hostInput = document.createElement('input');
    const hostRich = document.createElement('div');
    hostRich.setAttribute('contenteditable', 'true');
    document.body.append(hostBtn, hostInput, hostRich);

    const docKeydown = vi.fn();
    const docKeyup = vi.fn();
    document.addEventListener('keydown', docKeydown);
    document.addEventListener('keyup', docKeyup);

    // Space on a host button (e.g. open dropdown trigger) is swallowed on both keydown and keyup.
    hostBtn.focus();
    const down = new KeyboardEvent('keydown', {
      key: ' ',
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    const up = new KeyboardEvent('keyup', {
      key: ' ',
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    hostBtn.dispatchEvent(down);
    hostBtn.dispatchEvent(up);
    expect(down.defaultPrevented).toBe(true);
    expect(up.defaultPrevented).toBe(true);
    expect(docKeydown).not.toHaveBeenCalled();
    expect(docKeyup).not.toHaveBeenCalled();
    expect(onCapture).toHaveBeenCalledTimes(1);

    // Space inside an <input> passes through untouched.
    onCapture.mockClear();
    hostInput.focus();
    const inputSpace = new KeyboardEvent('keydown', {
      key: ' ',
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    hostInput.dispatchEvent(inputSpace);
    expect(inputSpace.defaultPrevented).toBe(false);
    expect(docKeydown).toHaveBeenCalledTimes(1);
    expect(onCapture).not.toHaveBeenCalled();

    // Space inside [contenteditable] passes through untouched.
    const richSpace = new KeyboardEvent('keydown', {
      key: ' ',
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    hostRich.dispatchEvent(richSpace);
    expect(richSpace.defaultPrevented).toBe(false);
    expect(onCapture).not.toHaveBeenCalled();

    // IME composing Space is ignored.
    hostBtn.focus();
    const imeSpace = new KeyboardEvent('keydown', {
      key: ' ',
      code: 'Space',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    hostBtn.dispatchEvent(imeSpace);
    expect(imeSpace.defaultPrevented).toBe(false);
    expect(onCapture).not.toHaveBeenCalled();

    document.removeEventListener('keydown', docKeydown);
    document.removeEventListener('keyup', docKeyup);
    life.abort();
  });

  it('shields capture-phase pointer events on the bar so host dropdowns do not collapse', () => {
    const life = new AbortController();
    const onCapture = vi.fn();
    const bar = createRetakeBar({
      strings: stringsFor('en'),
      signal: life.signal,
      onCapture,
      onBack: vi.fn(),
    });
    document.body.append(bar.el);

    const docCapturePointerDown = vi.fn();
    const docBubbleMouseDown = vi.fn();
    const docClick = vi.fn();
    document.addEventListener('pointerdown', docCapturePointerDown, { capture: true });
    document.addEventListener('mousedown', docBubbleMouseDown);
    document.addEventListener('click', docClick);

    const delayBtn = byAction(bar.el, 'delay')!;
    const pd = new PointerEvent('pointerdown', {
      bubbles: true,
      composed: true,
      cancelable: true,
      pointerType: 'mouse',
    });
    const md = new MouseEvent('mousedown', {
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    delayBtn.dispatchEvent(pd);
    delayBtn.dispatchEvent(md);

    expect(pd.defaultPrevented).toBe(true);
    expect(md.defaultPrevented).toBe(true);
    expect(docCapturePointerDown).not.toHaveBeenCalled();
    expect(docBubbleMouseDown).not.toHaveBeenCalled();

    // Click still activates the button inside the bar without bubbling to the host document.
    delayBtn.click();
    expect(bar.getState()).toBe('counting');
    expect(docClick).not.toHaveBeenCalled();

    document.removeEventListener('pointerdown', docCapturePointerDown, { capture: true });
    document.removeEventListener('mousedown', docBubbleMouseDown);
    document.removeEventListener('click', docClick);
    life.abort();
  });

  it('supports dragging the retake bar via its grip handle without leaking pointer events', () => {
    const life = new AbortController();
    const bar = createRetakeBar({
      strings: stringsFor('en'),
      signal: life.signal,
      onCapture: vi.fn(),
      onBack: vi.fn(),
    });
    document.body.append(bar.el);

    const grip = bar.el.querySelector<HTMLButtonElement>('.grip')!;
    expect(grip).not.toBeNull();
    grip.dispatchEvent(
      new PointerEvent('pointerdown', {
        button: 0,
        pointerId: 1,
        clientX: 100,
        clientY: 200,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        button: 0,
        buttons: 1,
        pointerId: 1,
        clientX: 140,
        clientY: 160,
        bubbles: true,
      }),
    );
    // H1 regression: releasing directly over the grip must clear drag even under capture shielding.
    grip.dispatchEvent(
      new PointerEvent('pointerup', {
        button: 0,
        buttons: 0,
        pointerId: 1,
        clientX: 140,
        clientY: 160,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
    expect(bar.el.style.getPropertyValue('--dx')).toBe('40px');
    expect(bar.el.style.getPropertyValue('--dy')).toBe('-40px');

    // Subsequent buttonless move with the same pointerId must leave the offset unchanged.
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        pointerId: 1,
        clientX: 180,
        clientY: 125,
        bubbles: true,
      }),
    );
    expect(bar.el.style.getPropertyValue('--dx')).toBe('40px');
    expect(bar.el.style.getPropertyValue('--dy')).toBe('-40px');

    // pointercancel and lostpointercapture on the grip also end active drags cleanly.
    for (const endEvent of ['pointercancel', 'lostpointercapture'] as const) {
      grip.dispatchEvent(
        new PointerEvent('pointerdown', {
          button: 0,
          buttons: 1,
          pointerId: 2,
          clientX: 140,
          clientY: 160,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
      grip.dispatchEvent(
        new PointerEvent(endEvent, {
          pointerId: 2,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', {
          pointerType: 'mouse',
          buttons: 1,
          pointerId: 2,
          clientX: 220,
          clientY: 100,
          bubbles: true,
        }),
      );
      expect(bar.el.style.getPropertyValue('--dx')).toBe('40px');
      expect(bar.el.style.getPropertyValue('--dy')).toBe('-40px');
    }
    life.abort();
  });
});
