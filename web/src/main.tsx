// The Astryx base styles the components require (issue #40): reset plus
// the astryx base layer. The theme stylesheet arrives with the generated
// astryx-themes module imported by src/app.tsx.
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.js';

/**
 * Entry point of the participant mini app SPA (issue #40): mounts the
 * themed application root into the page served by the server process
 * (ADR 0001).
 */
const rootElement = document.getElementById('root');
if (rootElement === null) {
  throw new Error('Root element #root is missing from index.html');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);