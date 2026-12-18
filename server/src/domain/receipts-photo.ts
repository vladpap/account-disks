import { eq } from 'drizzle-orm';
import type { Member } from '../auth/member.js';
import type { AppDatabase } from '../db/client.js';
import { HttpError } from '../errors.js';
import { receipts } from '../db/schema.js';
import { insertChangeLogEntry, toReceiptCard, type ReceiptCard } from './receipts.js';

/**
 * Photo replacement domain operation (issue #32, spec #17 «Фото»).
 *
 * The administrator replaces the card's photo so the current snapshot is
 * the one stored: the new file is already on disk under the month/uuid
 * rule (the route writes it before calling this operation, the same order
 * as the intake), and this operation points the card at it in one
 * transaction — the `receipts.photo_path` update plus the «photo_replaced»
 * change-log entry (field «photo», the «было → стало» relative paths).
 * Photo replacement has no outbox event: only intake, handover, and
 * own-media handover notify the chat (docs/data-model.md).
 *
 * The previous photo path is read inside the transaction, so the log
 * records exactly what the card pointed at when the replacement ran. The
 * route removes the old file from disk only after this transaction
 * commits, and removes the new file if the transaction fails.
 *
 * The module stays separate from domain/receipts.ts (the card-operations
 * slice) but builds on its shared seams instead of restating them: the
 * row→card mapper (toReceiptCard) and the change-log write seam
 * (insertChangeLogEntry).
 */

/** Everything the photo-replacement operation needs; the caller validates the inputs. */
export interface ReplaceReceiptPhotoCommand {
  /** The card whose photo is replaced. */
  receiptId: number;
  /**
   * Relative path of the new photo, already written to disk; the caller
   * removes the file again if this operation fails.
   */
  photoPath: string;
  /** The authenticated administrator the action is attributed to. */
  author: Member;
}

/** What the photo-replacement operation returns. */
export interface ReplaceReceiptPhotoResult {
  /** The updated receipt card. */
  card: ReceiptCard;
  /**
   * The photo path the card pointed at before the replacement, or null
   * when the card had no photo (own media may have none); the route
   * removes that file from disk after the commit.
   */
  previousPhotoPath: string | null;
}

/**
 * Points a card at its new photo in one transaction (issue #32).
 *
 * Reads the card inside the transaction (so the logged «было» value is
 * exactly what it pointed at when the replacement ran), updates
 * `photo_path`, and writes the «photo_replaced» change-log entry with the
 * field «photo» and the old/new relative paths. A card that had no photo
 * (own media may have none) simply gains one; its oldValue is null.
 *
 * Soft-deleted cards accept a replacement like every other administrator
 * card operation (the unified rule stated in editReceipt's docstring,
 * domain/receipts.ts): administrators see deleted cards, and the only
 * live-card rule is handover, a participant action. Only a truly unknown
 * id answers 404, the same answer the card read gives for hidden cards,
 * so existence is not leaked (decision #3).
 *
 * @param database The database to run the transaction on.
 * @param command The validated replacement command.
 * @returns The updated card and the photo path the card carried before.
 * @throws HttpError 404 "receipt_not_found" when the card does not exist;
 *   any database failure rolls the whole transaction back.
 */
export function replaceReceiptPhoto(
  database: AppDatabase,
  command: ReplaceReceiptPhotoCommand,
): ReplaceReceiptPhotoResult {
  const timestampUtc = new Date().toISOString();

  return database.transaction((tx) => {
    const existingReceipt = tx
      .select()
      .from(receipts)
      .where(eq(receipts.id, command.receiptId))
      .get();
    if (existingReceipt === undefined) {
      throw new HttpError(404, 'receipt_not_found', `Receipt ${command.receiptId} does not exist`);
    }
    const previousPhotoPath = existingReceipt.photoPath;

    tx.update(receipts)
      .set({ photoPath: command.photoPath })
      .where(eq(receipts.id, command.receiptId))
      .run();

    insertChangeLogEntry(tx, {
      receiptId: command.receiptId,
      timestampUtc,
      authorId: command.author.telegramUserId,
      action: 'photo_replaced',
      field: 'photo',
      oldValue: previousPhotoPath,
      newValue: command.photoPath,
    });

    // The row existed at the top of the transaction and was updated inside
    // it; the re-read cannot miss it.
    const updatedReceipt = tx
      .select()
      .from(receipts)
      .where(eq(receipts.id, command.receiptId))
      .get()!;
    return { card: toReceiptCard(updatedReceipt), previousPhotoPath };
  });
}