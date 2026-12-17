import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';

/**
 * Drizzle schema for the media tracking database (docs/data-model.md).
 *
 * The foundation slice (issue #22) carried only the users table; issue #23
 * adds the remaining five tables (projects, media_types, receipts,
 * change_log, outbox) on top of migration 0000. Migrations are append-only
 * (decision #13), so 0000 stays untouched.
 *
 * Id columns use `primaryKey({ autoIncrement: true })`, which Drizzle emits
 * as `integer PRIMARY KEY AUTOINCREMENT` — exactly the artifact's declaration.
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

/**
 * A film project the media belongs to (glossary: "Проект"). Created by a
 * participant at intake; renamed by administrators only. The normalized
 * name (lowercase, trimmed, whitespace collapsed — decision #7) is unique.
 */
export const projects = sqliteTable(
  'projects',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    normalizedName: text('normalized_name').notNull(),
    /** UTC, ISO 8601. */
    createdAt: text('created_at').notNull(),
    createdBy: integer('created_by')
      .notNull()
      .references(() => users.telegramUserId),
  },
  (table) => [unique('projects_normalized_name_unique').on(table.normalizedName)],
);

/**
 * Reference list of media types (glossary: "Носитель"): seeded with «диск»,
 * «LTO-кассета», «HDCAM-кассета», «DVD». Administrators add and rename
 * entries through the web interface; deletion is not provided (issue #23,
 * docs/data-model.md).
 */
export const mediaTypes = sqliteTable(
  'media_types',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
  },
  (table) => [unique('media_types_name_unique').on(table.name)],
);

/**
 * The kind of a receipt row (glossary: «поступление» vs «свои носители»).
 * Set at creation, never changed afterwards (docs/data-model.md).
 */
export type ReceiptKind = 'intake' | 'own_media';

/**
 * One intake of media: one batch of one type for one project (glossary:
 * "Поступление"). «Свои носители» live in the same table with
 * kind = 'own_media' and are born already handed over (decisions #6, #7).
 *
 * Statuses are not stored: «в наличии» means handover_date is empty,
 * «отдан заказчику» means it is filled, «удалён» means deleted_at is
 * filled (visible to administrators only — decision #3).
 */
export const receipts = sqliteTable(
  'receipts',
  {
    /** Technical key; never exposed as a media number (decision #2). */
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** 'intake' or 'own_media'; set at creation, never changed. */
    kind: text('kind').notNull(),
    mediaTypeId: integer('media_type_id')
      .notNull()
      .references(() => mediaTypes.id),
    /** Number of media in the batch; required, at least 1. */
    quantity: integer('quantity').notNull(),
    /** Always required, including for «свои носители». */
    projectId: integer('project_id')
      .notNull()
      .references(() => projects.id),
    /** Free text with customer-signed media names; optional (decision #2). */
    naming: text('naming'),
    /** 'YYYY-MM-DD' in Europe/Moscow; NULL only for 'own_media'. */
    intakeDate: text('intake_date'),
    /** NULL only for 'own_media'. */
    intakeAuthorId: integer('intake_author_id').references(() => users.telegramUserId),
    intakeNote: text('intake_note'),
    /** 'YYYY-MM-DD' in Europe/Moscow; set once, never again (decision #7). */
    handoverDate: text('handover_date'),
    handoverAuthorId: integer('handover_author_id').references(() => users.telegramUserId),
    /** Partial handovers are described here, not by extra rows. */
    handoverNote: text('handover_note'),
    /** Relative path on the VPS disk; mandatory at intake, optional for own media. */
    photoPath: text('photo_path'),
    /** UTC, ISO 8601. */
    createdAt: text('created_at').notNull(),
    /** Soft delete (decision #3); UTC, ISO 8601. */
    deletedAt: text('deleted_at'),
    deletedBy: integer('deleted_by').references(() => users.telegramUserId),
  },
  (table) => [
    check('receipts_kind_valid', sql`${table.kind} IN ('intake', 'own_media')`),
    check('receipts_quantity_at_least_one', sql`${table.quantity} >= 1`),
    index('receipts_project_id_index').on(table.projectId),
    index('receipts_handover_date_index').on(table.handoverDate),
  ],
);

/**
 * The lifecycle actions a change-log row records; mirrors the
 * change_log_action_valid CHECK constraint below.
 */
export type ChangeLogAction =
  | 'created'
  | 'handed_over'
  | 'edited'
  | 'deleted'
  | 'restored'
  | 'photo_replaced';

/**
 * Immutable history of actions on a receipt (glossary: "Журнал изменений"):
 * INSERT-only at the application level; one row per changed field for
 * edits («было → стало»). Project renames are not logged (the log covers
 * the receipt only).
 */
export const changeLog = sqliteTable(
  'change_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    receiptId: integer('receipt_id')
      .notNull()
      .references(() => receipts.id),
    /** UTC, ISO 8601. */
    timestamp: text('timestamp').notNull(),
    authorId: integer('author_id')
      .notNull()
      .references(() => users.telegramUserId),
    /** One of: created, handed_over, edited, deleted, restored, photo_replaced. */
    action: text('action').notNull(),
    /** Field name for 'edited'; 'photo' for 'photo_replaced'. */
    field: text('field'),
    oldValue: text('old_value'),
    newValue: text('new_value'),
  },
  (table) => [
    check(
      'change_log_action_valid',
      sql`${table.action} IN ('created', 'handed_over', 'edited', 'deleted', 'restored', 'photo_replaced')`,
    ),
    index('change_log_receipt_id_index').on(table.receiptId),
  ],
);

/**
 * The chat-notification events an outbox row carries (decision #5);
 * mirrors the outbox_event_valid CHECK constraint below.
 */
export type OutboxEvent = 'intake' | 'handed_over' | 'own_media_handed_over';

/**
 * Chat notifications to send (docs/data-model.md): one row per event,
 * created in the same transaction as the action. The bot sender delivers
 * with retries; the unique pair (receipt_id, event) guarantees one message
 * per event across restarts (decision #9).
 */
export const outbox = sqliteTable(
  'outbox',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** One of: intake, handed_over, own_media_handed_over (decision #5). */
    event: text('event').notNull(),
    receiptId: integer('receipt_id')
      .notNull()
      .references(() => receipts.id),
    /** One of: pending, sent, failed. */
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    /** Telegram message id of the sent message. */
    telegramMessageId: integer('telegram_message_id'),
    /** UTC, ISO 8601. */
    createdAt: text('created_at').notNull(),
    sentAt: text('sent_at'),
  },
  (table) => [
    check('outbox_event_valid', sql`${table.event} IN ('intake', 'handed_over', 'own_media_handed_over')`),
    check('outbox_status_valid', sql`${table.status} IN ('pending', 'sent', 'failed')`),
    unique('outbox_receipt_event_unique').on(table.receiptId, table.event),
    index('outbox_status_index').on(table.status),
  ],
);
