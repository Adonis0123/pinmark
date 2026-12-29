import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import manifest from './package.json' with { type: 'json' };

const fromPkg = (file: string) => fileURLToPath(new URL(file, import.meta.url));

/** Every file that a subpath of `exports` leads to, under any condition. */
function targets(entry: unknown): string[] {
  if (typeof entry === 'string') return [entry];
  return entry && typeof entry === 'object' ? Object.values(entry).flatMap(targets) : [];
}

describe('the file for a <script> tag', () => {
  // Imported, it defines nothing: a module keeps `var Pinmark` to itself and the file exports nothing.
  it('cannot be imported through a subpath of the package', () => {
    expect(targets(manifest.exports)).not.toContain(manifest.unpkg);
    expect(Object.keys(manifest.exports)).toEqual(['.', './custom', './package.json']);
  });
});

describe('zero-dependency bundle contract', () => {
  it('declares zero runtime npm dependencies', () => {
    const pkg = manifest as Record<string, unknown>;
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.peerDependencies).toBeUndefined();
    expect(pkg.optionalDependencies).toBeUndefined();
  });

  it('emits ESM, custom, IIFE, and type declarations with zero external imports and no snapdom bundle', () => {
    const distDir = fromPkg('./dist');
    expect(existsSync(fromPkg('./dist/index.js'))).toBe(true);
    expect(existsSync(fromPkg('./dist/index.d.ts'))).toBe(true);
    expect(existsSync(fromPkg('./dist/custom.js'))).toBe(true);
    expect(existsSync(fromPkg('./dist/custom.d.ts'))).toBe(true);
    expect(existsSync(fromPkg('./dist/pinmark.global.js'))).toBe(true);

    const jsFiles = readdirSync(distDir).filter((name) => name.endsWith('.js'));
    for (const file of jsFiles) {
      const source = readFileSync(fromPkg(`./dist/${file}`), 'utf8');
      // Only relative internal chunk imports are allowed; no bare npm specifiers may survive.
      const imports = [...source.matchAll(/\bimport\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g)].map(
        (m) => m[1]!,
      );
      for (const specifier of imports) {
        expect(specifier.startsWith('./'), `${file} has external import "${specifier}"`).toBe(true);
      }
      // `@zumer/snapdom` must never be bundled.
      expect(source).not.toContain('@zumer/snapdom');
      expect(source).not.toContain('zumer/snapdom');
    }
  });

  it('exposes the new APIs in the emitted TypeScript declarations', () => {
    const indexDts = readFileSync(fromPkg('./dist/index.d.ts'), 'utf8');
    const customDts = readFileSync(fromPkg('./dist/custom.d.ts'), 'utf8');
    for (const symbol of [
      'ThemeOption',
      'PageTarget',
      'SnapdomFn',
      'ArrowShape',
      'InteractiveState',
      'createDisplayMediaCapture',
      'createSnapdomCapture',
      'createConsoleErrorsEnricher',
      'createFailedRequestsEnricher',
      'createJsonExport',
      'formatSessionJson',
      'isPageTarget',
    ]) {
      expect(indexDts).toContain(symbol);
      expect(customDts).toContain(symbol);
    }
  });
});
