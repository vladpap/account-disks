import { useState } from 'react';
import { Theme } from '@astryxdesign/core/theme';
// Extensionless on purpose: `astryx doctor`'s theme-module-import check
// resolves the generated module by appending source extensions to the
// specifier, so a `.js` suffix would not match `astryx-themes.ts`.
import { themes, defaultThemeSlug } from '../astryx-themes';
import { AuthGate } from './auth/auth-gate.js';
import { OutsideTelegramScreen } from './auth/auth-screens.js';
import { bootstrapTelegramWebApp } from './telegram/web-app.js';

/**
 * The mini app root (issue #40).
 *
 * Three decisions happen here, once per page load:
 * - the Astryx theme wraps everything (the generated astryx-themes
 *   module; the neutral theme is the design-system default — a custom
 *   palette would extend it here, never via :root overrides);
 * - the Telegram bootstrap reads initData from the Web App SDK;
 * - outside Telegram (no initData) the pinned «откройте в Telegram»
 *   state renders without a single request; inside Telegram the session
 *   gate verifies the session and hands over to the app shell.
 */
export function App() {
  // The bootstrap touches window.Telegram and performs the SDK handshake
  // once; useState keeps it out of every re-render.
  const [initData] = useState<string | null>(() => bootstrapTelegramWebApp());

  return (
    <Theme theme={themes[defaultThemeSlug]}>
      {initData === null ? (
        <OutsideTelegramScreen />
      ) : (
        <AuthGate initData={initData} />
      )}
    </Theme>
  );
}