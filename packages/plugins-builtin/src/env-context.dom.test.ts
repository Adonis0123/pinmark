// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { collectEnvContext } from './index.js';

/** Own properties with their descriptors, so that a replaced value or getter is noticed. */
const shape = (target: object) => Object.getOwnPropertyDescriptors(target);

it('reads the real window without patching window, navigator, console or fetch', () => {
  const targets = [window, navigator, Object.getPrototypeOf(navigator) as object, console];
  const before = targets.map(shape);
  const env = collectEnvContext();
  expect(env?.viewport).toEqual({ w: window.innerWidth, h: window.innerHeight });
  targets.forEach((target, i) => expect(shape(target)).toEqual(before[i]));
});
