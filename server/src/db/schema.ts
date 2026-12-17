import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Drizzle schema for the media tracking database (docs/data-model.md).
 *
 * The foundation slice (issue #22) carries only the users table: it holds
 * the administrator flag the authorization middleware works with. Domain
 * tables (projects, media_types, receipts, change_log, outbox) arrive with
 * the data-migration ticket and must follow docs/data-model.md exactly.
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