import { defineConfig } from 'vitest/config';

// Separate from vite.config.js, which sets root: 'web' for the frontend build.
// The pairing engine lives under server/ and the standings maths under web/,
// and both are plain pure modules, so one node-environment run covers them.
export default defineConfig({
  test: {
    root: '.',
    include: ['server/**/*.test.js', 'web/src/**/*.test.js'],
    environment: 'node',
  },
});
