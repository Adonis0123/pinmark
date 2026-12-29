import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { UserConfig } from 'tsdown';
import { defineConfig } from 'tsdown';
import manifest from './package.json' with { type: 'json' };

// The entries are the sources of `packages/sdk`, so the workspace packages resolve from there and
// this manifest names none of them: `npm pack` ships a manifest as it is.
const sdk = (file: string) => fileURLToPath(new URL(`../sdk/${file}`, import.meta.url));
const fromPkg = (file: string) => fileURLToPath(new URL(file, import.meta.url));

/** Every file that a subpath of `exports` leads to, under any condition. */
function exportTargets(entry: unknown): string[] {
  if (typeof entry === 'string') return [entry];
  return entry && typeof entry === 'object' ? Object.values(entry).flatMap(exportTargets) : [];
}

/** Build-time zero-dependency bundle contract (SL-5). */
function verifyBundleContract(): void {
  const pkg = manifest as Record<string, unknown>;
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies'] as const) {
    if (pkg[field] !== undefined) {
      throw new Error(`@adonis0123/pinmark must not declare "${field}" in package.json.`);
    }
  }

  const exportKeys = Object.keys(manifest.exports);
  const expectedKeys = ['.', './custom', './package.json'];
  if (
    exportKeys.length !== expectedKeys.length ||
    exportKeys.some((key, i) => key !== expectedKeys[i])
  ) {
    throw new Error(
      `@adonis0123/pinmark exports keys must equal ${JSON.stringify(expectedKeys)}, got ${JSON.stringify(exportKeys)}.`,
    );
  }
  if (exportTargets(manifest.exports).includes(manifest.unpkg)) {
    throw new Error(`@adonis0123/pinmark exports must not expose unpkg IIFE "${manifest.unpkg}".`);
  }

  const requiredFiles = [
    './dist/index.js',
    './dist/index.d.ts',
    './dist/custom.js',
    './dist/custom.d.ts',
    './dist/pinmark.global.js',
  ];
  for (const file of requiredFiles) {
    if (!existsSync(fromPkg(file))) {
      throw new Error(`Expected emitted bundle file "${file}" is missing.`);
    }
  }

  const distDir = fromPkg('./dist');
  const jsFiles = readdirSync(distDir).filter((name) => name.endsWith('.js'));
  for (const file of jsFiles) {
    const source = readFileSync(fromPkg(`./dist/${file}`), 'utf8');
    const imports = [...source.matchAll(/\bimport\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g)].map(
      (m) => m[1]!,
    );
    for (const specifier of imports) {
      if (!specifier.startsWith('./')) {
        throw new Error(`Bundle "${file}" contains disallowed external import "${specifier}".`);
      }
    }
    if (source.includes('@zumer/snapdom') || source.includes('zumer/snapdom')) {
      throw new Error(`Bundle "${file}" must never bundle @zumer/snapdom.`);
    }
  }
}

// tsdown runs config array entries concurrently; verify once both entries finish writing `dist/`.
const completedBuilds = new Set<string>();
const onEntryBuilt = (name: string) => () => {
  completedBuilds.add(name);
  if (completedBuilds.size === 2) verifyBundleContract();
};

const shared: UserConfig = {
  platform: 'browser',
  target: 'es2022',
  tsconfig: sdk('tsconfig.json'),
  deps: {
    alwaysBundle: [/^@ua\//, '@medv/finder'],
    onlyBundle: ['@medv/finder'],
    // The package has no dependencies, so an import that survives would fail at the consumer.
    onlyImport: [],
  },
};

export default defineConfig([
  {
    ...shared,
    entry: { index: sdk('src/index.ts'), custom: sdk('src/custom.ts') },
    format: 'esm',
    dts: true,
    // JSDoc stays in the `.d.ts` files, where editors read it.
    outputOptions: { comments: { jsdoc: false } },
    // npm takes README and LICENSE only from the package folder; these two are copies.
    copy: [
      { from: sdk('README.md'), to: '.' },
      { from: fileURLToPath(new URL('../../LICENSE', import.meta.url)), to: '.' },
    ],
    onSuccess: onEntryBuilt('esm'),
  },
  {
    ...shared,
    entry: { 'pinmark.global': sdk('src/global.ts') },
    format: 'iife',
    globalName: 'Pinmark',
    minify: true,
    // tsdown would name it `pinmark.global.iife.js`.
    outputOptions: { entryFileNames: 'pinmark.global.js' },
    banner: `/*! ${manifest.name} ${manifest.version} | MIT | includes @medv/finder, MIT, (c) 2018 Anton Medvedev */`,
    onSuccess: onEntryBuilt('iife'),
  },
]);
