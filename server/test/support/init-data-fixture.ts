/**
 * Client-side initData builder for tests (issue #34).
 *
 * Stands in for the Telegram mini app: it assembles the same initData the
 * app sends — URL-encoded fields signed with the bot token — so integration
 * tests drive the real verification path (issue #18, Testing Decisions: the
 * application with a substituted Telegram client, never real Telegram).
 *
 * The signing primitives here are deliberately written out independently of
 * src/telegram/init-data.ts (they share only the node:crypto standard), so
 * a bug in the application's verification cannot hide behind the same bug
 * in the fixture. The algorithm itself is pinned by the Python-computed
 * known-answer vector in test/telegram-init-data.test.ts.
 */
import { createHmac } from 'node:crypto';

/** The test bot token; clearly fake, never a real credential (decision #15). */
export const TEST_BOT_TOKEN = '7777777777:AATestTelegramBotTokenDoNotUseInProd';

/** The query_id carried by test initData; constant for reproducibility. */
const TEST_QUERY_ID = 'AAHdFAoDAAAAAAAAAAQBEg';

/** The mini app user a test initData identifies. */
export interface TestInitDataUser {
  /**
   * Telegram user id, the stable identity (WebAppUser.id; branch
   * research/mini-app-initdata: docs/research/mini-app-initdata.md, §2).
   */
  telegramUserId: number;
  /** Display name; the users table requires it (schema.ts). */
  firstName: string;
  /** Optional Telegram username; null or omitted means none. */
  username?: string | null;
}

/** Options for buildTestInitData. */
export interface BuildTestInitDataOptions {
  /**
   * The bot token the fixture signs with; defaults to TEST_BOT_TOKEN. Pass
   * a different token to build initData the server must reject.
   */
  botToken?: string;
  /** The user the initData identifies; required — a member-less session is not a thing. */
  user: TestInitDataUser;
  /** The `auth_date` field in Unix seconds; the freshness check reads it. */
  authDateSeconds: number;
  /**
   * Additional fields folded into the signed set (e.g. chat context);
   * values are signed as given.
   */
  extraFields?: Record<string, string>;
}

/**
 * Builds a signed initData string the way the Telegram mini app would.
 *
 * @param options The signing token, the user, the auth_date, extra fields.
 * @returns The URL-encoded initData query string, hash field included.
 */
export function buildTestInitData(options: BuildTestInitDataOptions): string {
  const botToken = options.botToken ?? TEST_BOT_TOKEN;
  const { telegramUserId, firstName, username } = options.user;
  const userPayload: Record<string, unknown> = { id: telegramUserId, first_name: firstName };
  if (username !== undefined && username !== null && username !== '') {
    userPayload['username'] = username;
  }

  const fields: Record<string, string> = {
    auth_date: String(options.authDateSeconds),
    query_id: TEST_QUERY_ID,
    user: JSON.stringify(userPayload),
    ...options.extraFields,
  };

  // The data check string: sorted key=value lines joined with 0x0A, hash
  // excluded — the official algorithm (branch research/mini-app-initdata:
  // docs/research/mini-app-initdata.md, §3), recomputed here from scratch
  // instead of imported from the module under test.
  const dataCheckString = Object.entries(fields)
    .sort(([leftKey], [rightKey]) => (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  return new URLSearchParams({ ...fields, hash }).toString();
}