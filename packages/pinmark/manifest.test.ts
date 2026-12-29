import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import manifest from './package.json' with { type: 'json' };
import tsdownConfigs from './tsdown.config.js';

const fromPkg = (file: string) => fileURLToPath(new URL(file, import.meta.url));
const fromRoot = (file: string) => fileURLToPath(new URL(`../../${file}`, import.meta.url));

type PackageJson = {
  name?: string;
  private?: boolean;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

function readWorkspaceManifests(): Array<{ relPath: string; pkg: PackageJson }> {
  const result: Array<{ relPath: string; pkg: PackageJson }> = [];
  for (const dir of ['packages', 'apps']) {
    const absDir = fromRoot(dir);
    if (!existsSync(absDir)) continue;
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const relPath = `${dir}/${entry.name}/package.json`;
      const absPath = fromRoot(relPath);
      if (!existsSync(absPath)) continue;
      result.push({ relPath, pkg: JSON.parse(readFileSync(absPath, 'utf8')) as PackageJson });
    }
  }
  return result;
}

describe('package manifest and bundle contract', () => {
  it('emits dist artifacts and public .d.ts symbols while keeping workspace packages private', () => {
    for (const file of [
      './dist/index.js',
      './dist/index.d.ts',
      './dist/custom.js',
      './dist/custom.d.ts',
      './dist/pinmark.global.js',
    ]) {
      expect(existsSync(fromPkg(file)), `missing emitted file ${file}`).toBe(true);
    }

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
      expect(indexDts, `index.d.ts missing ${symbol}`).toContain(symbol);
      expect(customDts, `custom.d.ts missing ${symbol}`).toContain(symbol);
    }

    // E2: all non-pinmark workspace packages stay private, and pinmark declares zero workspace: specs.
    const workspaces = readWorkspaceManifests();
    expect(workspaces.length).toBeGreaterThan(1);
    for (const { relPath, pkg } of workspaces) {
      if (relPath === 'packages/pinmark/package.json') {
        for (const field of [
          'dependencies',
          'peerDependencies',
          'optionalDependencies',
          'devDependencies',
        ] as const) {
          const deps = pkg[field] ?? {};
          for (const [dep, spec] of Object.entries(deps)) {
            expect(
              spec.startsWith('workspace:'),
              `packages/pinmark/package.json ${field}.${dep} must not use workspace: (${spec})`,
            ).toBe(false);
          }
        }
      } else {
        expect(pkg.private, `${relPath} must set "private": true`).toBe(true);
      }
    }
  });

  it('keeps THIRD-PARTY-NOTICES.md in exact version parity with tsdown onlyBundle', () => {
    const configs = Array.isArray(tsdownConfigs) ? tsdownConfigs : [tsdownConfigs];
    const bundled = new Set<string>();
    for (const cfg of configs) {
      const only = (cfg as { deps?: { onlyBundle?: readonly unknown[] } }).deps?.onlyBundle ?? [];
      for (const item of only) {
        if (typeof item === 'string') bundled.add(item);
      }
    }
    expect(bundled.size).toBeGreaterThan(0);

    const pinnedVersions = new Map<string, string>();
    for (const { pkg } of readWorkspaceManifests()) {
      for (const field of ['dependencies', 'devDependencies'] as const) {
        for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
          if (bundled.has(name) && !spec.startsWith('workspace:')) {
            pinnedVersions.set(name, spec);
          }
        }
      }
    }

    const notices = readFileSync(fromPkg('./THIRD-PARTY-NOTICES.md'), 'utf8');
    expect(manifest.files).toContain('THIRD-PARTY-NOTICES.md');
    for (const dep of bundled) {
      const version = pinnedVersions.get(dep);
      expect(version, `could not find pinned workspace version for ${dep}`).toBeTruthy();
      expect(version, `${dep} version must be exact semver, got ${version}`).toMatch(
        /^\d+\.\d+\.\d+/,
      );
      expect(
        notices,
        `THIRD-PARTY-NOTICES.md must list "## ${dep} ${version}"`,
      ).toContain(`## ${dep} ${version}`);
    }
  });
});
