import { eq } from 'drizzle-orm';
import type { Member } from '../auth/member.js';
import type { AppDatabase, TransactionScope } from '../db/client.js';
import { HttpError } from '../errors.js';
import { changeLog, mediaTypes, outbox, receipts, type ReceiptKind } from '../db/schema.js';
import { resolveIntakeProjectId, type IntakeProjectSelector } from './projects.js';

/**
 * Receipt domain operations (issues #24–25, spec #17 «Операции над карточками»).
 *
 * Every action writes the card row, the immutable change-log entry, and the
 * outbox row in one transaction, following the lifecycle in
 * docs/data-model.md. This module covers intake («поступление»), handover
 * («отдача»), and «свои носители» (own media).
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

/** Everything the handover operation needs; the caller validates the inputs. */
export interface HandOverReceiptCommand {
  /** The card to mark handed over. */
  receiptId: number;
  /** Business handover date, 'YYYY-MM-DD' in Europe/Moscow (todayInMoscow). */
  handoverDate: string;
  /** Handover note, including a partial-handover description; null when empty. */
  handoverNote: string | null;
  /** The authenticated member the action is attributed to. */
  author: Member;
}

/** Everything the own-media operation needs; the caller validates the inputs. */
export interface CreateOwnMediaReceiptCommand {
  /** Media type id from the reference list. */
  mediaTypeId: number;
  /** Batch size; at least 1 (schema CHECK and zod both enforce). */
  quantity: number;
  /** Existing project id; own media never creates a project on the spot. */
  projectId: number;
  /** Handover note, including a partial-handover description; null when empty. */
  handoverNote: string | null;
  /** Business handover date, 'YYYY-MM-DD' in Europe/Moscow (todayInMoscow). */
  handoverDate: string;
  /**
   * Relative photo path of the file already written to disk, or null when
   * the form carried no photo (the photo is optional for own media); the
   * caller removes the file again if this operation fails.
   */
  photoPath: string | null;
  /** The authenticated member the action is attributed to. */
  author: Member;
}

/** Narrows a stored kind string to the schema's ReceiptKind union. */
function isReceiptKind(value: string): value is ReceiptKind {
  return value === 'intake' || value === 'own_media';
}

/**
 * Checks that a media type exists in the reference list.
 *
 * @param database The transaction scope to work in.
 * @param mediaTypeId The media type id from the form.
 * @returns The media type id.
 * @throws HttpError 400 "media_type_not_found" when the id is not in the
 *   reference list.
 */
function requireExistingMediaTypeId(database: TransactionScope, mediaTypeId: number): number {
  const mediaType = database
    .select({ id: mediaTypes.id })
    .from(mediaTypes)
    .where(eq(mediaTypes.id, mediaTypeId))
    .get();
  if (mediaType === undefined) {
    throw new HttpError(400, 'media_type_not_found', `Media type ${mediaTypeId} does not exist`);
  }
  return mediaType.id;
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
    requireExistingMediaTypeId(tx, command.mediaTypeId);

    // One row-values object feeds both the insert and the returned card
    // (via toReceiptCard), so the receipt column list lives in a single
    // place next to the domain operation that creates it.
    const receiptRow = {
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
    };
    const insertResult = tx.insert(receipts).values(receiptRow).run();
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

    return toReceiptCard({ ...receiptRow, id: receiptId });
  });
}

/**
 * Records «свои носители» (own media) as one transaction (issue #25): the
 * card is born already handed over — handover date is today in Moscow and
 * the author is the submitting member — with the «created» change-log
 * entry and the «own_media_handed_over» outbox row in the same
 * transaction. The project must already exist (own media never creates a
 * project on the spot), and naming is never filled (docs/data-model.md).
 *
 * @param database The database to run the transaction on.
 * @param command The validated own-media command.
 * @returns The created receipt card.
 * @throws HttpError from project/media-type resolution (400 codes); any
 *   database failure rolls the whole transaction back.
 */
export function createOwnMediaReceipt(database: AppDatabase, command: CreateOwnMediaReceiptCommand): ReceiptCard {
  // Same invariant as intake: the route's zod schema and the schema CHECK
  // reject quantity < 1 as well, but the domain operation enforces it
  // itself so no caller can bypass it (spec #17: invariants hold at schema
  // AND domain level).
  if (command.quantity < 1) {
    throw new HttpError(400, 'validation_failed', 'Quantity must be at least 1');
  }

  const createdAtUtc = new Date().toISOString();

  return database.transaction((tx) => {
    // Existing projects only: resolveIntakeProjectId's existing branch
    // answers 400 "project_not_found" for a missing one.
    const projectId = resolveIntakeProjectId(
      tx,
      { kind: 'existing', projectId: command.projectId },
      command.author.telegramUserId,
      createdAtUtc,
    );
    requireExistingMediaTypeId(tx, command.mediaTypeId);

    // One row-values object feeds both the insert and the returned card
    // (via toReceiptCard), mirroring the intake operation.
    const receiptRow = {
      kind: 'own_media',
      mediaTypeId: command.mediaTypeId,
      quantity: command.quantity,
      projectId,
      // Own media carries neither naming nor an intake half
      // (docs/data-model.md, issue #25).
      naming: null,
      intakeDate: null,
      intakeAuthorId: null,
      intakeNote: null,
      handoverDate: command.handoverDate,
      handoverAuthorId: command.author.telegramUserId,
      handoverNote: command.handoverNote,
      photoPath: command.photoPath,
      createdAt: createdAtUtc,
      deletedAt: null,
      deletedBy: null,
    };
    const insertResult = tx.insert(receipts).values(receiptRow).run();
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
        event: 'own_media_handed_over',
        receiptId,
        status: 'pending',
        attempts: 0,
        telegramMessageId: null,
        createdAt: createdAtUtc,
        sentAt: null,
      })
      .run();

    return toReceiptCard({ ...receiptRow, id: receiptId });
  });
}

/**
 * Marks a «в наличии» card as handed over («отдача», issue #25) in one
 * transaction: the card gains its handover date, author, and note; the
 * change log gains a «handed_over» entry; the outbox gains a
 * «handed_over» row for the chat notification.
 *
 * A partial handover changes nothing else — the note is the only place it
 * is described (glossary: «Заметка отдачи»; decision #7).
 *
 * @param database The database to run the transaction on.
 * @param command The validated handover command.
 * @returns The updated receipt card.
 * @throws HttpError 404 "receipt_not_found" when the card does not exist or
 *   is softly deleted (a deleted card is not «в наличии»; decision #3);
 *   409 "handover_already_marked" when the card already has a handover date
 *   (decision #7); any database failure rolls the whole transaction back.
 */
export function handOverReceipt(database: AppDatabase, command: HandOverReceiptCommand): ReceiptCard {
  const handoverTimestampUtc = new Date().toISOString();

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
    if (existingReceipt.handoverDate !== null) {
      // Handover is stamped once (decision #7); the schema-level backstop is
      // the outbox UNIQUE (receipt_id, event), but rejecting here keeps the
      // failure a structured error instead of a constraint violation.
      throw new HttpError(
        409,
        'handover_already_marked',
        `Receipt ${command.receiptId} is already handed over`,
      );
    }

    tx.update(receipts)
      .set({
        handoverDate: command.handoverDate,
        handoverAuthorId: command.author.telegramUserId,
        handoverNote: command.handoverNote,
      })
      .where(eq(receipts.id, command.receiptId))
      .run();

    tx.insert(changeLog)
      .values({
        receiptId: command.receiptId,
        timestamp: handoverTimestampUtc,
        authorId: command.author.telegramUserId,
        action: 'handed_over',
        field: null,
        oldValue: null,
        newValue: null,
      })
      .run();

    tx.insert(outbox)
      .values({
        event: 'handed_over',
        receiptId: command.receiptId,
        status: 'pending',
        attempts: 0,
        telegramMessageId: null,
        createdAt: handoverTimestampUtc,
        sentAt: null,
      })
      .run();

    // The row existed at the top of the transaction and was updated inside
    // it; the re-read cannot miss it.
    const updatedReceipt = tx
      .select()
      .from(receipts)
      .where(eq(receipts.id, command.receiptId))
      .get()!;
    return toReceiptCard(updatedReceipt);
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