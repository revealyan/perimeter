import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: [
      { find: '@perimeter/protocol', replacement: fileURLToPath(new URL('./packages/protocol/src/index.ts', import.meta.url)) },
      // ядро сессии: подпути ./src/* идут напрямую (перепродажа по старым путям supervisor'а — ими)
      { find: /^@perimeter\/engine\/src\/(.*)$/, replacement: fileURLToPath(new URL('./packages/engine/src', import.meta.url)) + '/$1' },
      { find: /^@perimeter\/engine$/, replacement: fileURLToPath(new URL('./packages/engine/src/index.ts', import.meta.url)) },
    ],
  },
  test: {
    include: ['packages/*/src/**/*.spec.ts', 'apps/desktop/renderer/src/**/*.spec.{ts,tsx}', 'apps/desktop/main/**/*.spec.mjs', 'apps/web/src/**/*.spec.{ts,tsx}'],
    setupFiles: ['./vitest.setup.ts'],
  },
});
