import { expect, it, vi } from 'vitest';
import { createUndoOrder } from './undo-order.js';

const step = () => ({ undo: vi.fn(), redo: vi.fn() });

it('orders text and custom undo/redo steps, handles returning to prior text, and clears redo on new change', () => {
  const order = createUndoOrder();
  const image = step();
  order.typed('insertText', '', 'a');
  order.add(image);
  order.typed('insertText', 'a', 'ab');
  expect(order.next('undo')).toBe('text');
  order.travelled('undo', 'a');
  expect(order.next('undo')).toBe('done');
  expect(image.undo).toHaveBeenCalledTimes(1);
  expect(order.next('undo')).toBe('text');
  order.travelled('undo', '');
  // The browser has more on its stack, but it belongs to another field.
  expect(order.next('undo')).toBe('empty');

  expect(order.next('redo')).toBe('text');
  order.travelled('redo', 'a');
  expect(order.next('redo')).toBe('done');
  expect(image.redo).toHaveBeenCalledTimes(1);
  expect(order.next('redo')).toBe('text');
  order.travelled('redo', 'ab');
  expect(order.next('redo')).toBe('empty');

  // Text returning to its previous value still unwinds text steps before the custom step.
  const sameText = createUndoOrder();
  const img2 = step();
  sameText.add(img2);
  sameText.typed('insertText', '', 'x');
  sameText.typed('deleteContentBackward', 'x', '');
  expect(sameText.next('undo')).toBe('text');
  sameText.travelled('undo', 'x');
  expect(sameText.next('undo')).toBe('text');
  expect(img2.undo).not.toHaveBeenCalled();
  sameText.travelled('undo', '');
  expect(sameText.next('undo')).toBe('done');

  // A new change forgets previously undone redo steps.
  const clearRedo = createUndoOrder();
  clearRedo.typed('insertText', '', 'a');
  clearRedo.next('undo');
  clearRedo.travelled('undo', '');
  clearRedo.add(step());
  expect(clearRedo.next('redo')).toBe('empty');
});

it('stays with the text while the browser takes typing back in pieces', () => {
  const order = createUndoOrder();
  const image = step();
  order.add(image);
  order.typed('insertText', '', 'one two');
  expect(order.next('undo')).toBe('text');
  order.travelled('undo', 'one ');
  expect(order.next('undo')).toBe('text');
  order.travelled('undo', '');
  expect(order.next('undo')).toBe('done');
});

it('goes on when the browser has lost a step, and passes over steps without effect', () => {
  const order = createUndoOrder();
  const image = step();
  order.add(image);
  order.add({ ...step(), isVoid: () => true });
  order.typed('insertText', '', 'a');
  expect(order.next('undo')).toBe('text');
  // No answer from the browser: the text stayed as it was.
  expect(order.next('undo')).toBe('done');
  expect(image.undo).toHaveBeenCalledTimes(1);
});
