import { count } from 'drizzle-orm';
import type { AppDatabase } from './client.js';
import { users } from './schema.js';

/**
 * First-administrator seed (issue #23, docs/data-model.md).
 *
 * The media-type reference list is seeded by migration 0002; the first
 * administrator is seeded here because the Telegram user id is
 * deployment-specific and cannot live in static SQL.
 *
 * The seed is one-shot: it runs only while the users table is empty (the
 * first database open). Afterwards the administrator list is owned by the
 * web interface (decision #3), so reopening a database never re-promotes a
 * user an administrator has demoted. Set ADMIN_TELEGRAM_ID before the first
 * start; adding it later will not seed anyone.
 */

/** Environment variable holding the first administrator's Telegram user id. */
export const ADMIN_TELEGRAM_ID_VARIABLE = 'ADMIN_TELEGRAM_ID';

/** Environment variable holding the first administrator's display name. */
export const ADMIN_FIRST_NAME_VARIABLE = 'ADMIN_FIRST_NAME';

/** Display name used when ADMIN_FIRST_NAME is not set. */
const DEFAULT_ADMIN_FIRST_NAME = 'Администратор';

/**
 * Seeds the first administrator from the environment, once.
 *
 * Reads ADMIN_TELEGRAM_ID (a positive integer; required to seed anything)
 * and ADMIN_FIRST_NAME (display name, defaults to DEFAULT_ADMIN_FIRST_NAME).
 * Seeds only while the users table is empty: creates the user with
 * is_admin = true. Any later open — even with the variables still set —
 * leaves the existing users untouched.
 *
 * @param database The opened database to seed into.
 * @returns True when the administrator was seeded, false when nothing was
 *   done (ADMIN_TELEGRAM_ID not set, or the users table already has rows).
 * @throws If ADMIN_TELEGRAM_ID is set to a value that is not a positive
 *   integer, so a typo fails fast instead of creating a wrong administrator.
 */
export function seedFirstAdministrator(database: AppDatabase): boolean {
  const rawTelegramUserId = process.env[ADMIN_TELEGRAM_ID_VARIABLE];
  if (rawTelegramUserId === undefined || rawTelegramUserId === '') {
    return false;
  }

  const telegramUserId = Number(rawTelegramUserId);
  if (!Number.isInteger(telegramUserId) || telegramUserId <= 0) {
    throw new Error(
      `${ADMIN_TELEGRAM_ID_VARIABLE} must be a positive integer, got "${rawTelegramUserId}"`,
    );
  }

  const existingUserCount = database.select({ value: count() }).from(users).get()!.value;
  if (existingUserCount > 0) {
    return false;
  }

  const firstName = process.env[ADMIN_FIRST_NAME_VARIABLE] ?? DEFAULT_ADMIN_FIRST_NAME;
  database
    .insert(users)
    .values({
      telegramUserId,
      firstName,
      username: null,
      isAdmin: true,
      createdAt: new Date().toISOString(),
    })
    .run();

  return true;
}
