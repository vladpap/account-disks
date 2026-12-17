import { eq } from 'drizzle-orm';
import type { Member } from '../auth/member.js';
import type { AppDatabase } from '../db/client.js';
import { HttpError } from '../errors.js';
import { changeLog, mediaTypes, outbox, receipts, type ReceiptKind } from '../db/schema.js';
import { resolveIntakeProjectId, type IntakeProjectSelector } from './projects.js';

/**
 * Receipt domain operations (issue #24, spec #17 «Операции над карточками»).
 *
 * Every action writes the card row, the immutable change-log entry, and the
 * outbox row in one transaction, following the lifecycle in
 * docs/data-model.md. This module covers intake («поступление»); handover
 * and «свои носители» arrive with issue #25.
 */

/**
 * A receipt card as the API exposes it: the stored receipt without the
 * soft-delete internals (visibility rules decide who may see a deleted
 * card at all — decision #3).
 */
export interface ReceiptCard {
  /** Technical autoincrement key; never a media number (decision #2). */
  id: number;
  /** 'intake' or 'own_media'; fixed at creation. */
  kind: ReceiptKind;
  /** Media type id from the reference list. */
  mediaTypeId: number;
  /** Number of media in the batch; at least 1. */
  quantity: number;
  /** Project the batch belongs to. */
  projectId: number;
  /** Free text with customer-signed media names; optional. */
  naming: string | null;
  /** 'YYYY-MM-DD' in Europe/Moscow; NULL only for 'own_media'. */
  intakeDate: string | null;
  /** Telegram user id of the intake author; NULL only for 'own_media'. */
  intakeAuthorId: number | null;
  /** Free text written at intake; optional. */
  intakeNote: string | null;
  /** 'YYYY-MM-DD' in Europe/Moscow; NULL while «в наличии». */
  handoverDate: string | null;
  /** Telegram user id of the handover author. */
  handoverAuthorId: number | null;
  /** Free text for the handover, including partial handovers. */
  handoverNote: string | null;
  /** Relative path of the photo on the VPS disk. */
  photoPath: string | null;
  /** UTC, ISO 8601. */
  createdAt: string;
}

/** Everything the intake operation needs; the caller validates the inputs. */
export interface CreateIntakeReceiptCommand {
  /** How the form referenced the project: existing id or new name. */
  project: IntakeProjectSelector;
  /** Media type id from the reference list. */
  mediaTypeId: number;
  /** Batch size; at least 1 (schema CHECK and zod both enforce). */
  quantity: number;
  /** Customer-signed media names; null when the form left it empty. */
  naming: string | null;
  /** Intake note; null when the form left it empty. */
  intakeNote: string | null;
  /** Business intake date, 'YYYY-MM-DD' in Europe/Moscow (todayInMoscow). */
  intakeDate: string;
  /**
   * Relative photo path of the file already written to disk; the caller
   * removes the file again if this operation fails.
   */
  photoPath: string;
  /** The authenticated member the action is attributed to. */
  author: Member;
}

/** Narrows a stored kind string to the schema's ReceiptKind union. */
function isReceiptKind(value: string): value is ReceiptKind {
  return value === 'intake' || value === 'own_media';
}

/**
 * Maps a stored receipt row onto the public card shape.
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
 * Records an intake («поступление») as one transaction.
 *
 * Writes, atomically: the `receipts` row (kind 'intake', date and author
 * stamped by the caller's validated command), the `change_log` «created»
 * entry, and the `outbox` «intake» row the chat sender will pick up. The
 * project is resolved (and created when new) inside the same transaction,
 * so a duplicate-name rejection leaves no partial state behind.
 *
 * @param database The database to run the transaction on.
 * @param command The validated intake command.
 * @returns The created receipt card.
 * @throws HttpError from project/media-type resolution (400/409 codes);
 *   any database failure rolls the whole transaction back.
 */
export function createIntakeReceipt(database: AppDatabase, command: CreateIntakeReceiptCommand): ReceiptCard {
  // The route's zod schema rejects quantity < 1 and the schema CHECK would
  // too; the domain operation enforces the invariant itself so no caller can
  // bypass it (spec #17: invariants hold at schema AND domain level).
  if (command.quantity < 1) {
    throw new HttpError(400, 'validation_failed', 'Quantity must be at least 1');
  }

  const createdAtUtc = new Date().toISOString();

  return database.transaction((tx) => {
    const projectId = resolveIntakeProjectId(tx, command.project, command.author.telegramUserId, createdAtUtc);

    const mediaType = tx
      .select({ id: mediaTypes.id })
      .from(mediaTypes)
      .where(eq(mediaTypes.id, command.mediaTypeId))
      .get();
    if (mediaType === undefined) {
      throw new HttpError(400, 'media_type_not_found', `Media type ${command.mediaTypeId} does not exist`);
    }

    const insertResult = tx
      .insert(receipts)
      .values({
        kind: 'intake',
        mediaTypeId: command.mediaTypeId,
        quantity: command.quantity,
        projectId,
        naming: command.naming,
        intakeDate: command.intakeDate,
        intakeAuthorId: command.author.telegramUserId,
        intakeNote: command.intakeNote,
        handoverDate: null,
        handoverAuthorId: null,
        handoverNote: null,
        photoPath: command.photoPath,
        createdAt: createdAtUtc,
        deletedAt: null,
        deletedBy: null,
      })
      .run();
    const receiptId = Number(insertResult.lastInsertRowid);

    tx.insert(changeLog)
      .values({
        receiptId,
        timestamp: createdAtUtc,
        authorId: command.author.telegramUserId,
        action: 'created',
        field: null,
        oldValue: null,
        newValue: null,
      })
      .run();

    tx.insert(outbox)
      .values({
        event: 'intake',
        receiptId,
        status: 'pending',
        attempts: 0,
        telegramMessageId: null,
        createdAt: createdAtUtc,
        sentAt: null,
      })
      .run();

    return {
      id: receiptId,
      kind: 'intake',
      mediaTypeId: command.mediaTypeId,
      quantity: command.quantity,
      projectId,
      naming: command.naming,
      intakeDate: command.intakeDate,
      intakeAuthorId: command.author.telegramUserId,
      intakeNote: command.intakeNote,
      handoverDate: null,
      handoverAuthorId: null,
      handoverNote: null,
      photoPath: command.photoPath,
      createdAt: createdAtUtc,
    };
  });
}

/**
 * Reads one receipt card by id (issue #24).
 *
 * Soft-delete visibility follows decision #3: a deleted card is invisible
 * to participants and visible to administrators.
 *
 * @param database The database to query.
 * @param receiptId The card id to read.
 * @param viewer The authenticated member reading the card.
 * @returns The card, or null when it does not exist or is hidden from the
 *   viewer (deleted and the viewer is not an administrator).
 */
export function getReceiptById(
  database: AppDatabase,
  receiptId: number,
  viewer: Member,
): ReceiptCard | null {
  const row = database
    .select()
    .from(receipts)
    .where(eq(receipts.id, receiptId))
    .get();
  if (row === undefined) {
    return null;
  }
  if (row.deletedAt !== null && !viewer.isAdmin) {
    return null;
  }
  return toReceiptCard(row);
}