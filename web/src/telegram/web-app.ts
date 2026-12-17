/**
 * Telegram Web App bootstrap (issue #40).
 *
 * The mini app is opened through the direct link t.me/<bot>/<app> from
 * the pinned chat message; inside Telegram the page runs in a webview or
 * iframe where the Telegram Web App SDK (loaded from
 * https://telegram.org/js/telegram-web-app.js in index.html) exposes
 * window.Telegram.WebApp. Its initData is the session credential: a
 * URL-encoded query string of signed fields the server verifies per
 * request (server/src/telegram/init-data.ts). The client only forwards
 * it — never parses, stores, or logs it (decision #16: secrets stay out
 * of logs).
 *
 * Outside Telegram the SDK is inert: window.Telegram.WebApp is missing
 * or carries no initData. The caller shows the «откройте в Telegram»
 * state in that case (spec #19 story 3); no request is needed for it.
 */

/** The subset of window.Telegram.WebApp the mini app uses. */
interface TelegramWebAppLike {
  /**
   * Session credential: URL-encoded signed fields (query_id, auth_date,
   * user, hash, ...). Empty or absent outside Telegram.
   */
  initData?: string;
  /** Tells Telegram the web app is ready, hiding its loading placeholder. */
  ready(): void;
  /** Expands the web app to the full available height. */
  expand(): void;
}

/** The subset of the global Telegram object the mini app uses. */
interface TelegramGlobalLike {
  WebApp?: TelegramWebAppLike;
}

declare global {
  interface Window {
    Telegram?: TelegramGlobalLike;
  }
}

/**
 * Reads the session credential and performs the standard mini app
 * handshake with the Telegram SDK.
 *
 * @returns The initData string when running inside Telegram, or null
 *   when the page was opened outside Telegram (missing SDK or empty
 *   initData) — the caller shows the «откройте в Telegram» state then.
 */
export function bootstrapTelegramWebApp(): string | null {
  const webApp = window.Telegram?.WebApp;
  if (webApp === undefined) {
    return null;
  }
  const initData = webApp.initData;
  if (initData === undefined || initData === '') {
    return null;
  }
  // Standard handshake: ready() releases Telegram's loading placeholder,
  // expand() claims the full webview height. Both are safe no-ops in
  // environments that ignore them.
  webApp.ready();
  webApp.expand();
  return initData;
}