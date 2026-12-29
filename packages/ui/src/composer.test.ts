import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Composer, ComposerOptions } from './composer.js';
import { createComposer } from './composer.js';

const labels = { placeholder: 'Write', name: 'Field', submit: 'Keep', waiting: 'Wait' };
const onSubmit = vi.fn();
const onCancel = vi.fn();
const onFiles = vi.fn();
let life: AbortController;
let composer: Composer;

function mount(options: Partial<ComposerOptions> = {}): HTMLTextAreaElement {
  composer = createComposer({ labels, signal: life.signal, onSubmit, onCancel, onFiles, ...options });
  document.body.append(composer.el);
  composer.focus();
  return composer.el.querySelector('textarea')!;
}
function type(input: HTMLTextAreaElement, text: string): void {
  input.value = text;
  input.dispatchEvent(new InputEvent('input', { inputType: 'insertText' }));
}
function key(target: EventTarget, name: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, composed: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}
const button = () => composer.el.querySelector<HTMLButtonElement>('.composer-submit')!;
const status = () => composer.el.querySelector<HTMLElement>('.composer-status')!;
const task = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  life = new AbortController();
  for (const mock of [onSubmit, onCancel, onFiles]) mock.mockReset();
});
afterEach(() => {
  life.abort();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it('submits trimmed text once per key press and keeps inner whitespace', () => {
  const input = mount();
  expect(button().disabled).toBe(true);
  type(input, '\n\tone\n\t two \n');
  expect(key(input, 'Enter', { repeat: true }).defaultPrevented).toBe(true);
  expect(onSubmit).not.toHaveBeenCalled();
  key(input, 'Enter');
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ text: 'one\n\t two', isDirty: true });
  key(input, 'Enter', { ctrlKey: true });
  expect(onSubmit).toHaveBeenCalledTimes(2);
});

it('starts new lines with Shift and Alt, and with Return alone on touch screens', () => {
  const input = mount();
  type(input, 'a');
  expect(key(input, 'Enter', { shiftKey: true }).defaultPrevented).toBe(false);
  key(input, 'Enter', { altKey: true });
  expect(input.value).toBe('a\n');
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) => ({ matches: query === '(pointer: coarse)' }) as MediaQueryList,
  );
  expect(key(input, 'Enter').defaultPrevented).toBe(false);
  expect(onSubmit).not.toHaveBeenCalled();
  button().click();
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it('leaves every key of a composition to the input method, in the order of Safari too', async () => {
  const input = mount();
  const onPage = vi.fn();
  document.addEventListener('keydown', onPage, { capture: true, signal: life.signal });
  type(input, 'ni');
  input.dispatchEvent(new CompositionEvent('compositionstart'));
  expect(composer.getState().isComposing).toBe(true);
  for (const [name, init] of [
    ['Enter', {}],
    ['Enter', { metaKey: true }],
    ['Escape', {}],
    ['Process', {}],
  ] as const) {
    expect(key(input, name, init).defaultPrevented).toBe(false);
  }
  input.dispatchEvent(new CompositionEvent('compositionend'));
  key(input, 'Enter');
  key(input, 'Escape');
  expect(onSubmit).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
  // Nor may a dialog of the page close on the Escape that only dropped a candidate.
  expect(onPage.mock.calls.filter(([event]) => event.key === 'Escape')).toEqual([]);
  await task();
  key(input, 'Enter');
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it('does not stay in a composition that lost the focus', async () => {
  const input = mount();
  type(input, 'ni');
  input.dispatchEvent(new CompositionEvent('compositionstart'));
  composer.endComposition();
  await task();
  composer.focus();
  key(input, 'Enter');
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ text: 'ni', isDirty: true });
});

it('marks text beyond the limit instead of cutting it', () => {
  const limit = { max: 10, counter: (n: number) => `${n} used`, tooLong: (n: number) => `${n} is too long` };
  const input = mount({ limit });
  type(input, 'x'.repeat(8));
  expect(status().hidden).toBe(true);
  type(input, 'x'.repeat(9));
  expect(status().textContent).toBe('9 used');
  type(input, 'x'.repeat(30));
  expect(status().textContent).toBe('30 is too long');
  expect(input.value).toHaveLength(30);
  expect(button().disabled).toBe(true);
  key(input, 'Enter');
  expect(onSubmit).not.toHaveBeenCalled();
});

it('waits for the gate, unless the user goes on or gives up', async () => {
  let open = (_isReady: boolean) => {};
  let isReady = false;
  const canSubmit = () => isReady || new Promise<boolean>((resolve) => (open = resolve));
  const input = mount({ canSubmit });
  key(input, 'Enter');
  expect(button().getAttribute('aria-busy')).toBe('true');
  expect(button().title).toBe('Wait');
  open(false);
  await task();
  expect(button().title).toBe('Keep');
  for (const interrupt of [() => type(input, 'more'), () => key(input, 'Escape')]) {
    key(input, 'Enter');
    interrupt();
    open(true);
    await task();
    expect(onSubmit).not.toHaveBeenCalled();
  }
  key(input, 'Enter');
  isReady = true;
  open(true);
  await task();
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it('lets an open dialog in a slot take Escape first', () => {
  const dialog = document.createElement('dialog');
  const input = mount({ slots: { below: [dialog] } });
  dialog.showModal();
  key(input, 'Escape');
  expect(dialog.open).toBe(false);
  expect(onCancel).not.toHaveBeenCalled();
  key(input, 'Escape', { repeat: true });
  expect(onCancel).not.toHaveBeenCalled();
  key(input, 'Escape');
  expect(onCancel).toHaveBeenCalledExactlyOnceWith('escape');
});

it('keeps files from the page even when nobody wants them', () => {
  mount({ onFiles: undefined });
  for (const name of ['dragover', 'drop']) {
    const event = new MouseEvent(name, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [], items: [] } });
    composer.el.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }
});

it('starts over after a reset', () => {
  const input = mount({ text: 'saved' });
  type(input, 'saved and changed');
  expect(composer.getState()).toMatchObject({ isDirty: true });
  composer.reset('other');
  expect(composer.getState()).toMatchObject({ text: 'other', isDirty: false });
  expect(key(input, 'z', { metaKey: true }).defaultPrevented).toBe(true);
});

it('reserves footer height first when max-height is tightly constrained (H2)', () => {
  const attach = document.createElement('button');
  const remove = document.createElement('button');
  const input = mount({
    header: { badge: '1', target: 'Area', hint: 'Esc cancel' },
    slots: { leading: [attach], trailing: [remove] },
  });
  const ctx = composer.el.querySelector<HTMLElement>('.composer-ctx')!;
  const row = composer.el.querySelector<HTMLElement>('.composer-row')!;
  const footer = composer.el.querySelector<HTMLElement>('.composer-footer')!;

  // Simulate 667x375 landscape touch geometry: 112px maxHeight, 25px ctx, 56px coarse footer, 72px 3-line text.
  composer.el.style.maxHeight = '112px';
  composer.el.style.borderTopWidth = '1px';
  composer.el.style.borderBottomWidth = '1px';
  row.style.paddingTop = '10px';
  row.style.paddingBottom = '10px';
  input.style.lineHeight = '24px';
  Object.defineProperty(ctx, 'offsetHeight', { configurable: true, value: 25 });
  Object.defineProperty(footer, 'offsetHeight', { configurable: true, value: 56 });
  Object.defineProperty(input, 'scrollHeight', { configurable: true, value: 72 });

  type(input, 'line 1\nline 2\nline 3');
  const rowMin = Number.parseFloat(row.style.minHeight);
  // 112 - 2 (border) - 25 (ctx) - 56 (footer) = 29px max remaining for text row so footer never clips.
  expect(rowMin).toBeLessThanOrEqual(29);
  expect(rowMin).toBeGreaterThanOrEqual(0);
  expect(footer.contains(attach)).toBe(true);
  expect(footer.contains(remove)).toBe(true);
  expect(footer.contains(button())).toBe(true);
});
