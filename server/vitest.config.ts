import path from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  test: {
    // Never pick up the copies of these tests inside a build (`next build` writes .next/standalone).
    exclude: [...configDefaults.exclude, '**/.next/**'],
    globalSetup: './tests/global-setup.ts',
    setupFiles: ['./tests/setup-env.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
