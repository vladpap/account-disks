import { eq } from 'drizzle-orm';
import type { AppDatabase } from './client.js';
import { users } from './schema.js';

/**
 * First-administrator seed (issue #23, docs/data-model.md).
 *
 * The media-type reference list is seeded by migration 0002; the first
 * administrator is seeded here because the Telegram user id is
 * deployment-specific and cannot live in static SQL. The seed is idempotent:
 * re-running it promotes an existing user to administrator and never
 * demotes or duplicates anyone.
 */

/** Environment variable holding the first administrator's Telegram user id. */
const ADMIN_TELEGRAM_ID_VARIABLE = 'ADMIN_TELEGRAM_ID';

/** Environment variable holding the first administrator's display name. */
const ADMIN_FIRST_NAME_VARIABLE = 'ADMIN_FIRST_NAME';

/** Display name used when ADMIN_FIRST_NAME is not set. */
const DEFAULT_ADMIN_FIRST_NAME = 'Администратор';

/**
 * Seeds the first administrator from the environment.
 *
 * Reads ADMIN_TELEGRAM_ID (a positive integer; required to seed anything)
 * and ADMIN_FIRST_NAME (display name, defaults to DEFAULT_ADMIN_FIRST_NAME).
 * When the user does not exist yet, the row is created with is_admin = true;
 * when the user already exists (for example, created by the Telegram
 * upsert), the row is promoted to administrator without touching its name.
 *
 * @param database The opened database to seed into.
 * @returns True when an administrator was seeded or promoted, false when
 *   ADMIN_TELEGRAM_ID is not set and nothing was done.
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

  const firstName = process.env[ADMIN_FIRST_NAME_VARIABLE] ?? DEFAULT_ADMIN_FIRST_NAME;
  const existingUser = database
    .select()
    .from(users)
    .where(eq(users.telegramUserId, telegramUserId))
    .get();

  if (existingUser === undefined) {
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
  } else if (!existingUser.isAdmin) {
    database
      .update(users)
      .set({ isAdmin: true })
      .where(eq(users.telegramUserId, telegramUserId))
      .run();
  }

  return true;
}