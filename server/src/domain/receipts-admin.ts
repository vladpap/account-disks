import { eq } from 'drizzle-orm';
import type { Member } from '../auth/member.js';
import type { AppDatabase } from '../db/client.js';
import { HttpError } from '../errors.js';
import { receipts } from '../db/schema.js';
import { insertChangeLogEntry, type ReceiptCard } from './receipts.js';

/**
 * Soft delete and restore of receipt cards (issue #29, spec #17 stories
 * 15–16, decision #3).
 *
 * A soft delete never erases data: the delete stamps the card's
 * deleted_at/deleted_by and records a «deleted» journal entry (glossary:
 * «журнал изменений»); the restore clears the stamp and records a
 * «restored» entry, so an erroneous deletion is correctable and the card
 * returns to the registry. Both actions are administrator-only — the
 * routes compose the requireAdmin guard — and the stored card keeps every
 * field, so a restored card is byte-identical to the deleted one.
 *
 * Visibility is NOT re-implemented here: getReceiptById/listReceipts in
 * domain/receipts.ts already hide deleted cards from participants and
 * exclude them from the «в наличии» counter (decision #3).
 *
 * Neither action writes an outbox row: the outbox events are intake,
 * handed_over, and own_media_handed_over only (docs/data-model.md
 * lifecycle), and a delete/restore carries no chat notification.
 */

/**
 * A receipt card as the admin delete/restore endpoints answer (issue #29):
 * the public card plus its soft-delete stamp, so the administrator sees
 * the delete moment — and its absence once the card is restored.
 */
export interface AdminReceiptCard extends ReceiptCard {
  /** Soft-delete stamp (UTC, ISO 8601); null while the card is in the registry. */
  deletedAt: string | null;
}

/** Command inputs for the soft delete (issue #29). */
export interface DeleteReceiptCommand {
  /** The card to softly delete. */
  receiptId: number;
  /** The authenticated administrator the action is attributed to. */
  author: Member;
}

/** Command inputs for the restore (issue #29). */
export interface RestoreReceiptCommand {
  /** The card to bring back to the registry. */
  receiptId: number;
  /** The authenticated administrator the action is attributed to. */
  author: Member;
}

/**
 * Maps a stored receipt row onto the admin response shape.
 *
 * Mirrors the private card mapper in domain/receipts.ts plus the delete
 * stamp; extending ReceiptCard keeps the field list compile-checked
 * against the public card shape, so the two can never drift silently.
 *
 * @param row The receipt row selected from the database.
 * @returns The card body with the delete stamp.
 * @throws If the row carries a kind the schema CHECK should have excluded.
 */
function toAdminReceiptCard(row: typeof receipts.$inferSelect): AdminReceiptCard {
  if (row.kind !== 'intake' && row.kind !== 'own_media') {
    throw new Error(`Receipt ${row.id} carries an unknown kind "${row.kind}"`);
  }
  return {
    id: row.id,
    kind: row.kind,
    mediaTypeId: row.mediaTypeId,
    quantity: row.quantity,
    projectId: row.projectId,
    naming: row.naming,
    intakeDate: row.intakeDate,
    intakeAuthorId: row.intakeAuthorId,
    intakeNote: row.intakeNote,
    handoverDate: row.handoverDate,
    handoverAuthorId: row.handoverAuthorId,
    handoverNote: row.handoverNote,
    photoPath: row.photoPath,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt,
  };
}

/**
 * Softly deletes a receipt card (issue #29) as one transaction: the card
 * gains its deleted_at/deleted_by stamp, and the change log gains the
 * «deleted» entry with the same author and instant. The card data stays
 * intact (decision #3) — only the stamp changes.
 *
 * @param database The database to run the transaction on.
 * @param command The validated delete command.
 * @returns The updated card with its delete stamp.
 * @throws HttpError 404 "receipt_not_found" when the card does not exist;
 *   409 "already_deleted" when the card is already deleted; any database
 *   failure rolls the whole transaction back.
 */
export function deleteReceipt(database: AppDatabase, command: DeleteReceiptCommand): AdminReceiptCard {
  // One «now» per request: the delete stamp and the journal entry share it.
  const deletedAtUtc = new Date().toISOString();

  return database.transaction((tx) => {
    const existingReceipt = tx
      .select()
      .from(receipts)
      .where(eq(receipts.id, command.receiptId))
      .get();
    if (existingReceipt === undefined) {
      throw new HttpError(404, 'receipt_not_found', `Receipt ${command.receiptId} does not exist`);
    }
    if (existingReceipt.deletedAt !== null) {
      // Deleting an already deleted card would rewrite the original stamp
      // and append a duplicate journal entry; reject instead.
      throw new HttpError(409, 'already_deleted', `Receipt ${command.receiptId} is already deleted`);
    }

    tx.update(receipts)
      .set({ deletedAt: deletedAtUtc, deletedBy: command.author.telegramUserId })
      .where(eq(receipts.id, command.receiptId))
      .run();

    insertChangeLogEntry(tx, {
      receiptId: command.receiptId,
      timestampUtc: deletedAtUtc,
      authorId: command.author.telegramUserId,
      action: 'deleted',
    });

    // The row existed at the top of the transaction and was updated inside
    // it; the re-read cannot miss it.
    const updatedReceipt = tx
      .select()
      .from(receipts)
      .where(eq(receipts.id, command.receiptId))
      .get()!;
    return toAdminReceiptCard(updatedReceipt);
  });
}

/**
 * Restores a softly deleted receipt card (issue #29, spec #17 story 16) as
 * one transaction: the deleted_at/deleted_by stamp is cleared, and the
 * change log gains the «restored» entry with the same author and instant.
 * The card returns to the registry with every field intact — the soft
 * delete never erased anything.
 *
 * @param database The database to run the transaction on.
 * @param command The validated restore command.
 * @returns The updated card with its (now cleared) delete stamp.
 * @throws HttpError 404 "receipt_not_found" when the card does not exist;
 *   409 "card_not_deleted" when the card is not deleted (restoring a live
 *   card would append a journal entry for an action that never happened);
 *   any database failure rolls the whole transaction back.
 */
export function restoreReceipt(database: AppDatabase, command: RestoreReceiptCommand): AdminReceiptCard {
  // One «now» per request: the journal entry carries the restore instant.
  const restoredAtUtc = new Date().toISOString();

  return database.transaction((tx) => {
    const existingReceipt = tx
      .select()
      .from(receipts)
      .where(eq(receipts.id, command.receiptId))
      .get();
    if (existingReceipt === undefined) {
      throw new HttpError(404, 'receipt_not_found', `Receipt ${command.receiptId} does not exist`);
    }
    if (existingReceipt.deletedAt === null) {
      throw new HttpError(409, 'card_not_deleted', `Receipt ${command.receiptId} is not deleted`);
    }

    tx.update(receipts)
      .set({ deletedAt: null, deletedBy: null })
      .where(eq(receipts.id, command.receiptId))
      .run();

    insertChangeLogEntry(tx, {
      receiptId: command.receiptId,
      timestampUtc: restoredAtUtc,
      authorId: command.author.telegramUserId,
      action: 'restored',
    });

    // The row existed at the top of the transaction and was updated inside
    // it; the re-read cannot miss it.
    const updatedReceipt = tx
      .select()
      .from(receipts)
      .where(eq(receipts.id, command.receiptId))
      .get()!;
    return toAdminReceiptCard(updatedReceipt);
  });
}