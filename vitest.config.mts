import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.spec.ts', 'cli/**/*.spec.ts', 'web/src/**/*.spec.ts'],
  },
});
