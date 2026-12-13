import { defineConfig } from 'vitest/config';

// Only the repository's own tests: a clone under .claude/scratch must never be collected.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
