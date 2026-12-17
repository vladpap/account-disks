import { eq } from 'drizzle-orm';
import type { Member } from '../auth/member.js';
import type { AppDatabase } from '../db/client.js';
import { HttpError } from '../errors.js';
import { receipts, type ReceiptKind } from '../db/schema.js';
import { insertChangeLogEntry, type ReceiptCard } from './receipts.js';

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
 * This module is separate from domain/receipts.ts so the parallel card
 * edits of other tickets never collide with it; it imports the shared
 * change-log write seam instead of restating it.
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

/** Narrows a stored kind string to the schema's ReceiptKind union. */
function isReceiptKind(value: string): value is ReceiptKind {
  return value === 'intake' || value === 'own_media';
}

/**
 * Maps a stored receipt row onto the public card shape.
 *
 * Mirrors the private mapper of domain/receipts.ts rather than importing
 * it: that module is owned by the parallel card-edit slices, and the
 * mapper is the one piece of it this operation needs.
 *
 * @param row The receipt row selected from the database.
 * @returns The card body.
 * @throws If the row carries a kind the schema CHECK should have excluded.
 */
function toReceiptCard(row: typeof receipts.$inferSelect): ReceiptCard {
  if (!isReceiptKind(row.kind)) {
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
  };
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
 * Soft-deleted cards are out of the registry and accept no replacement,
 * the same rule the handover operation follows (decision #3); missing and
 * deleted cards get the same 404 so existence is not leaked.
 *
 * @param database The database to run the transaction on.
 * @param command The validated replacement command.
 * @returns The updated card and the photo path the card carried before.
 * @throws HttpError 404 "receipt_not_found" when the card does not exist or
 *   is softly deleted; any database failure rolls the whole transaction
 *   back.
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
    if (existingReceipt === undefined || existingReceipt.deletedAt !== null) {
      // Missing and hidden cards get the same answer as the card read:
      // existence is not leaked (decision #3).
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