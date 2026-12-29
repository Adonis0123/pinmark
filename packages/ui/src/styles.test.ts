// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COMPOSER_CSS } from './composer-styles.js';
import { CSS } from './styles.js';
import { TRAY_CSS } from './tray-styles.js';

function contrastAgainstWhite(hex: string): number {
  const clean = hex.replace('#', '');
  const toLinear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const r = toLinear(Number.parseInt(clean.slice(0, 2), 16));
  const g = toLinear(Number.parseInt(clean.slice(2, 4), 16));
  const b = toLinear(Number.parseInt(clean.slice(4, 6), 16));
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (1 + 0.05) / (lum + 0.05);
}

/** Every selector list of `css`, with the at-rules around it, outermost first. */
function rulesOf(css: string): Array<{ selector: string; within: string[] }> {
  const rules: Array<{ selector: string; within: string[] }> = [];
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

describe('Light Studio Chrome CSS contracts', () => {
  it('locks color-scheme, uses custom thin scrollbars, and avoids hardcoded blue/white halo or transition: all', () => {
    expect(CSS).toContain('color-scheme: light');
    expect(CSS).toContain('color-scheme: dark');
    expect(COMPOSER_CSS).toContain('color-scheme: var(--composer-color-scheme, light)');
    expect(CSS).not.toContain('rgb(37 99 235');
    expect(TRAY_CSS).not.toContain('rgb(255 255 255 / 0.85)');
    expect(CSS).not.toMatch(/transition:\s*all\b/i);
    expect(COMPOSER_CSS).not.toMatch(/transition:\s*all\b/i);
    expect(TRAY_CSS).not.toMatch(/transition:\s*all\b/i);

    for (const selector of ['.composer textarea', '.inspector-body', '.payload', '.thumbs']) {
      expect(CSS).toContain(`${selector}::-webkit-scrollbar`);
    }
    expect(COMPOSER_CSS).toContain('scrollbar-width: thin');
    expect(TRAY_CSS).toContain('scrollbar-width: thin');
  });

  it('meets WCAG AA (>= 4.5:1) for dark-theme primary button fill and hover against white (M6)', () => {
    const darkBlock = CSS.match(/:host\(\[data-theme="dark"\]\)\s*\{([^}]*)\}/)?.[1] ?? '';
    const restHex = darkBlock.match(/--blue:\s*var\(--pinmark-accent,\s*(#[0-9a-fA-F]{6})\)/)?.[1];
    const hoverHex = darkBlock.match(/--blue-hover:\s*var\(--pinmark-accent-hover,\s*(#[0-9a-fA-F]{6})\)/)?.[1];
    expect(restHex).toBeDefined();
    expect(hoverHex).toBeDefined();
    expect(contrastAgainstWhite(restHex!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastAgainstWhite(hoverHex!)).toBeGreaterThanOrEqual(4.5);

    const demoComposerHtml = readFileSync(new URL('../../../apps/demo/composer.html', import.meta.url), 'utf8');
    const demoDark = demoComposerHtml.match(/:root\[data-composer-theme="dark"\]\s*\.composer\s*\{([^}]*)\}/)?.[1] ?? '';
    const demoRest = demoDark.match(/--composer-accent:\s*(#[0-9a-fA-F]{6})/)?.[1];
    const demoHover = demoDark.match(/--composer-accent-hover:\s*(#[0-9a-fA-F]{6})/)?.[1];
    expect(demoRest).toBeDefined();
    expect(demoHover).toBeDefined();
    expect(contrastAgainstWhite(demoRest!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastAgainstWhite(demoHover!)).toBeGreaterThanOrEqual(4.5);
  });

  it('wraps narrow toolbars cleanly and only hides passive hints on mobile (M1, M2)', () => {
    const narrowRules = rulesOf(CSS).filter(({ within }) =>
      within.includes('@media (max-width: 480px)'),
    );
    const narrowSelectors = narrowRules.map(({ selector }) => selector);
    expect(narrowSelectors).toContain('.hint[data-passive]');
    expect(narrowSelectors).not.toContain('.hint');
    expect(CSS).toMatch(/@media \(max-width: 480px\)[\s\S]*\.capsule\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(COMPOSER_CSS).toContain('.composer[data-room] > .composer-row { flex: 1 1 auto; flex-shrink: 1000; min-height: 0 !important; }');
  });
});
