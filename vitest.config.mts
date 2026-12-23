import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 20_000,
    include: ['src/**/*.spec.ts', 'cli/**/*.spec.ts', 'web/src/**/*.spec.ts'],
  },
});
