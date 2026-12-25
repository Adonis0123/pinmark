import { expect, it, vi } from 'vitest';
import { createUndoOrder } from './undo-order.js';

const step = () => ({ undo: vi.fn(), redo: vi.fn() });

it('takes text and other changes back in the order they happened, and repeats them', () => {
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
});

it('is not misled by text that comes back to what it was', () => {
  const order = createUndoOrder();
  const image = step();
  order.add(image);
  order.typed('insertText', '', 'x');
  order.typed('deleteContentBackward', 'x', '');
  expect(order.next('undo')).toBe('text');
  order.travelled('undo', 'x');
  expect(order.next('undo')).toBe('text');
  expect(image.undo).not.toHaveBeenCalled();
  order.travelled('undo', '');
  expect(order.next('undo')).toBe('done');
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

it('forgets what was taken back once something new happens', () => {
  const order = createUndoOrder();
  order.typed('insertText', '', 'a');
  order.next('undo');
  order.travelled('undo', '');
  order.add(step());
  expect(order.next('redo')).toBe('empty');
});
