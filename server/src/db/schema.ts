import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Drizzle schema for the media tracking database (docs/data-model.md).
 *
 * The foundation slice (issue #22) carries only the users table: the
 * smallest real table from the agreed data model, proving the
 * Drizzle + migrations + WAL wiring end to end. The authorization
 * middleware does not read this table; it takes the member from a
 * MemberResolver. Issue #23 adds the remaining five tables (projects,
 * media_types, receipts, change_log, outbox) and the seed migrations on
 * top of migration 0000 here; migrations are append-only, so 0000 stays.
 */
export const users = sqliteTable('users', {
  /** Telegram user id; primary key and attribution for all actions. */
  telegramUserId: integer('telegram_user_id').primaryKey(),
  firstName: text('first_name').notNull(),
  username: text('username'),
  /** Administrator list; edited through the web interface (decision #3). */
  isAdmin: integer('is_admin', { mode: 'boolean' }).notNull().default(false),
  /** UTC, ISO 8601. */
  createdAt: text('created_at').notNull(),
});