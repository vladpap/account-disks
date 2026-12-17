import { eq } from 'drizzle-orm';
import type { Member } from '../auth/member.js';
import type { AppDatabase } from '../db/client.js';
import { HttpError } from '../errors.js';
import { receipts } from '../db/schema.js';
import { insertChangeLogEntry, toReceiptCard, type ReceiptCard } from './receipts.js';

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
 * the delete moment — and its absence once the card is restored. Built on
 * the shared row→card mapper (toReceiptCard in domain/receipts.ts) plus
 * the stamp, so the field list cannot drift from the public card shape.
 */
export interface AdminReceiptCard extends ReceiptCard {
  /** Soft-delete stamp (UTC, ISO 8601); null while the card is in the registry. */
  deletedAt: string | null;
}

/**
 * Command inputs for the soft delete and the restore (issue #29): the two
 * operations are identical in shape — the card to act on and the
 * authenticated administrator the action is attributed to — so one type
 * serves both.
 */
export interface ReceiptIdAuthorCommand {
  /** The card to softly delete or to bring back to the registry. */
  receiptId: number;
  /** The authenticated administrator the action is attributed to. */
  author: Member;
}

/**
 * Shared transaction body of deleteReceipt and restoreReceipt (issue #29):
 * load the card, answer 404 "receipt_not_found" for a missing one, apply
 * the caller's state guard, stamp the deleted_at/deleted_by columns,
 * record the journal entry, and re-read the card for the answer. The two
 * operations differ only in the stamp they write, the journal action they
 * record, and their guard — everything else is this one shape.
 *
 * @param database The database to run the transaction on.
 * @param command The card and the attributed administrator.
 * @param mutation The stamp, journal action, and state guard of the action.
 * @returns The updated card with its (possibly cleared) delete stamp.
 * @throws HttpError 404 "receipt_not_found" when the card does not exist,
 *   whatever the guard rejects with, and any database failure, which rolls
 *   the whole transaction back.
 */
function mutateDeletedStamp(
  database: AppDatabase,
  command: ReceiptIdAuthorCommand,
  mutation: {
    /** The journal action to record: 'deleted' or 'restored'. */
    action: 'deleted' | 'restored';
    /** The new deleted_at stamp: the delete instant, or null to restore. */
    deletedAt: string | null;
    /** UTC instant the journal entry carries (the action's single «now»). */
    timestampUtc: string;
    /**
     * Rejects a card whose current delete stamp does not accept the
     * mutation, or null to let it through. The guard runs inside the
     * transaction after the load, so it judges the committed state.
     */
    rejectWhen: (storedDeletedAt: string | null) => HttpError | null;
  },
): AdminReceiptCard {
  return database.transaction((tx) => {
    const existingReceipt = tx
      .select()
      .from(receipts)
      .where(eq(receipts.id, command.receiptId))
      .get();
    if (existingReceipt === undefined) {
      throw new HttpError(404, 'receipt_not_found', `Receipt ${command.receiptId} does not exist`);
    }
    const rejection = mutation.rejectWhen(existingReceipt.deletedAt);
    if (rejection !== null) {
      throw rejection;
    }

    tx.update(receipts)
      .set({
        deletedAt: mutation.deletedAt,
        // The stamp and its author share a state: clearing the stamp
        // (restore) clears the author too.
        deletedBy: mutation.deletedAt === null ? null : command.author.telegramUserId,
      })
      .where(eq(receipts.id, command.receiptId))
      .run();

    insertChangeLogEntry(tx, {
      receiptId: command.receiptId,
      timestampUtc: mutation.timestampUtc,
      authorId: command.author.telegramUserId,
      action: mutation.action,
    });

    // The row existed at the top of the transaction and was updated inside
    // it; the re-read cannot miss it.
    const updatedReceipt = tx
      .select()
      .from(receipts)
      .where(eq(receipts.id, command.receiptId))
      .get()!;
    return { ...toReceiptCard(updatedReceipt), deletedAt: updatedReceipt.deletedAt };
  });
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
export function deleteReceipt(database: AppDatabase, command: ReceiptIdAuthorCommand): AdminReceiptCard {
  // One «now» per request: the delete stamp and the journal entry share it.
  const deletedAtUtc = new Date().toISOString();

  return mutateDeletedStamp(database, command, {
    action: 'deleted',
    deletedAt: deletedAtUtc,
    timestampUtc: deletedAtUtc,
    // Deleting an already deleted card would rewrite the original stamp
    // and append a duplicate journal entry; reject instead.
    rejectWhen: (storedDeletedAt) =>
      storedDeletedAt !== null
        ? new HttpError(409, 'already_deleted', `Receipt ${command.receiptId} is already deleted`)
        : null,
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
export function restoreReceipt(database: AppDatabase, command: ReceiptIdAuthorCommand): AdminReceiptCard {
  // One «now» per request: the journal entry carries the restore instant.
  const restoredAtUtc = new Date().toISOString();

  return mutateDeletedStamp(database, command, {
    action: 'restored',
    deletedAt: null,
    timestampUtc: restoredAtUtc,
    // Restoring a live card would append a journal entry for an action
    // that never happened; reject instead.
    rejectWhen: (storedDeletedAt) =>
      storedDeletedAt === null
        ? new HttpError(409, 'card_not_deleted', `Receipt ${command.receiptId} is not deleted`)
        : null,
  });
}