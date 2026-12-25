import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const port = { port: 4330, strictPort: true };

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  server: port,
  preview: port,
  build: { rollupOptions: { input: ['index.html', 'acceptance.html', 'composer.html'].map(page) } },
});
