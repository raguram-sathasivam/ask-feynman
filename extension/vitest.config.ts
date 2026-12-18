import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: { __TEST_HOOKS__: 'false' },
  test: { environment: 'jsdom', include: ['test/**/*.test.ts'] },
});
