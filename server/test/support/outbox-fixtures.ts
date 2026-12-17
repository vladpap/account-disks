/**
 * Shared row fixtures for the outbox sender tests (issues #36/#37).
 *
 * The sender test files seed `pending` outbox rows directly and read the
 * bookkeeping columns back after each drain cycle; these helpers were the
 * same code in every file, so they live here once. They only touch the
 * schema the sender joins read (receipt, project, media type, outbox).
 */
import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/client.js';
import { mediaTypes, outbox, receipts, type OutboxEvent, type ReceiptKind } from '../../src/db/schema.js';
import { FIXTURE_TIMESTAMP } from './fixtures.js';

/**
 * Looks up a seeded media type by name.
 *
 * @param database The database to query.
 * @param name The media type name from the seed migration.
 * @returns The media type id.
 * @throws If the seed migration did not create the type.
 */
export function mediaTypeIdByName(database: AppDatabase, name: string): number {
  const row = database
    .select({ id: mediaTypes.id })
    .from(mediaTypes)
    .where(eq(mediaTypes.name, name))
    .get();
  if (row === undefined) {
    throw new Error(`Media type "${name}" is missing; the seed migration did not run`);
  }
  return row.id;
}

/**
 * Inserts one receipt plus its `pending` outbox row and returns both ids.
 *
 * The receipt carries only what the sender's joins read (project, media
 * type, photo path); author and handover columns stay null because the
 * sender never looks at them.
 *
 * @param database The harness database to insert into.
 * @param options Event, references, optional photo path, and creation time.
 * @returns The new receipt id and outbox id.
 */
export function insertPendingOutboxRow(
  database: AppDatabase,
  options: {
    event: OutboxEvent;
    projectId: number;
    mediaTypeId: number;
    photoPath?: string | null;
    createdAt?: string;
  },
): { receiptId: number; outboxId: number } {
  const kind: ReceiptKind =
    options.event === 'own_media_handed_over' ? 'own_media' : 'intake';
  const createdAt = options.createdAt ?? FIXTURE_TIMESTAMP;
  const receiptRow = database
    .insert(receipts)
    .values({
      kind,
      mediaTypeId: options.mediaTypeId,
      quantity: 1,
      projectId: options.projectId,
      photoPath: options.photoPath ?? null,
      createdAt,
    })
    .returning({ id: receipts.id })
    .get()!;
  const outboxRow = database
    .insert(outbox)
    .values({
      event: options.event,
      receiptId: receiptRow.id,
      status: 'pending',
      attempts: 0,
      telegramMessageId: null,
      createdAt,
      sentAt: null,
    })
    .returning({ id: outbox.id })
    .get()!;
  return { receiptId: receiptRow.id, outboxId: outboxRow.id };
}

/**
 * Reads one outbox row by id.
 *
 * @param database The harness database to query.
 * @param outboxId The row id.
 * @returns The stored outbox row.
 * @throws If the row is missing — the sender never deletes rows, so a
 *   vanished row means the test seeded the wrong id.
 */
export function readOutboxRow(database: AppDatabase, outboxId: number) {
  const row = database.select().from(outbox).where(eq(outbox.id, outboxId)).get();
  if (row === undefined) {
    throw new Error(`Outbox row ${outboxId} vanished`);
  }
  return row;
}