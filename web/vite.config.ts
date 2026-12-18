import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Vite configuration for the participant mini app SPA (issue #40).
 *
 * The build output (dist/) is what the server process serves statically
 * (server/src/spa/static-serving.ts, ADR 0001). The dev proxy below
 * forwards /api to a locally running server so the x-telegram-init-data
 * header flows same-origin during development, without a CORS setup.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
  build: {
    outDir: 'dist',
  },
});