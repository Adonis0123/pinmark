import { describe, expect, it } from 'vitest';
import { isTransparent } from './style.js';

describe('isTransparent', () => {
  it.each([
    'transparent',
    'rgba(0, 0, 0, 0)',
    'color(srgb 1 0 0 / 0)',
    'oklch(0.5 0.1 20 / 0)',
    'rgb(0 0 0 / 0%)',
  ])('is true for %s', (color) => {
    expect(isTransparent(color)).toBe(true);
  });

  it.each(['', 'rgb(0, 0, 0)', 'rgba(0, 0, 0, 0.5)', 'oklch(0 0 0)', 'oklch(0 0 0 / 0.1)'])(
    'is false for %j',
    (color) => {
      expect(isTransparent(color)).toBe(false);
    },
  );
});
