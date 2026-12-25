import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(`../../packages/${path}`, import.meta.url));

export default defineConfig({
  resolve: {
    // Tests run before the packages are built, so they read the sources instead of `dist`.
    alias: {
      '@ua/browser': source('browser/src/index.ts'),
      '@ua/ui': source('ui/src/index.ts'),
      '@ua/core': source('core/src/index.ts'),
      '@ua/plugins-builtin': source('plugins-builtin/src/index.ts'),
    },
  },
});
