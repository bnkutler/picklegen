import { defineConfig } from 'vitest/config';

// Separate from vite.config.js, which sets root: 'web' for the frontend build.
// The engine tests live under server/, so they need the project root.
export default defineConfig({
  test: {
    root: '.',
    include: ['server/**/*.test.js'],
    environment: 'node',
  },
});
