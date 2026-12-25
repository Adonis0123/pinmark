// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { COMPOSER_CSS } from './composer-styles.js';
import { CSS } from './styles.js';
import { TRAY_CSS } from './tray-styles.js';

const HOVER_GUARD = '@media (hover: hover) and (pointer: fine)';

/** Every selector list of `css`, with the at-rules around it, outermost first. */
function rulesOf(css: string): Array<{ selector: string; within: string[] }> {
  const rules: Array<{ selector: string; within: string[] }> = [];
  /** One entry per open block: its at-rule, or null for a block of declarations. */
  const open: Array<string | null> = [];
  let text = '';
  for (const char of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (char === '{') {
      const prelude = text.trim();
      const within = open.filter((rule) => rule !== null);
      if (prelude.startsWith('@')) open.push(prelude);
      else {
        rules.push({ selector: prelude, within });
        open.push(null);
      }
      text = '';
    } else if (char === '}') {
      open.pop();
      text = '';
    } else if (char === ';') text = '';
    else text += char;
  }
  return rules;
}

describe('hover styles', () => {
  it.each([
    ['styles.ts', CSS],
    ['composer-styles.ts', COMPOSER_CSS],
    ['tray-styles.ts', TRAY_CSS],
  ])('%s: apply only where a pointer can hover, so a tap leaves none behind', (_name, css) => {
    const hovering = rulesOf(css).filter(({ selector }) => selector.includes(':hover'));
    expect(hovering.length).toBeGreaterThan(0);
    const unguarded = hovering.filter(({ within }) => !within.includes(HOVER_GUARD));
    expect(unguarded.map(({ selector }) => selector)).toEqual([]);
  });

  it('keep the note of a pin and the menu reachable by keyboard', () => {
    const outside = rulesOf(CSS)
      .filter(({ within }) => within.length === 0)
      .map(({ selector }) => selector);
    expect(outside).toContain('.pin:focus-visible:not([data-selected]) .pin-note');
    expect(outside).toContain('.menu-item:focus-visible');
  });
});
