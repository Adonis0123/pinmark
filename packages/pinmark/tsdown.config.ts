import { fileURLToPath } from 'node:url';
import type { UserConfig } from 'tsdown';
import { defineConfig } from 'tsdown';
import manifest from './package.json' with { type: 'json' };

// The entries are the sources of `packages/sdk`, so the workspace packages resolve from there and
// this manifest names none of them: `npm pack` ships a manifest as it is.
const sdk = (file: string) => fileURLToPath(new URL(`../sdk/${file}`, import.meta.url));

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
  },
]);
