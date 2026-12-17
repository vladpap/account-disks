import { defineConfig } from 'vitest/config';

/**
 * Vitest configuration for the web package.
 *
 * The tests here cover the pure logic seams (auth failure mapping, API
 * client header contract); they run in the Node environment and need no
 * DOM. Component-level verification happens on the test contour
 * (docs/acceptance-telegram-contour.md), not in this package.
 */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});