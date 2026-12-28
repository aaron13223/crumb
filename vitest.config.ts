/** @fileoverview Test settings. */
import {defineConfig} from 'vitest/config';

/* oxlint-disable-next-line import/no-default-export -- vitest needs it. */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    exclude: ['node_modules/**', 'tests/lint/fixtures/**', '.mini-runs/**'],
    testTimeout: 20_000,
  },
});
