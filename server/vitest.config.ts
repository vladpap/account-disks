import { defineConfig } from 'vitest/config';

/**
 * Vitest configuration for the server package.
 *
 * Integration tests live in test/ and run against the real application
 * (Fastify + SQLite) on temporary database files; no mocks at this layer.
 */
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});