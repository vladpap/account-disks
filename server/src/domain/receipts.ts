import { and, desc, eq, gte, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import type { Member } from '../auth/member.js';
import type { AppDatabase, TransactionScope } from '../db/client.js';
import { HttpError } from '../errors.js';
import {
  changeLog,
  mediaTypes,
  outbox,
  receipts,
  users,
  type ChangeLogAction,
  type OutboxEvent,
  type ReceiptKind,
} from '../db/schema.js';
import { resolveProjectId, type ProjectSelector } from './projects.js';

/**
 * Receipt domain operations (issues #24–26, spec #17 «Операции над карточками»).
 *
 * Every action writes the card row, the immutable change-log entry, and the
 * outbox row in one transaction, following the lifecycle in
 * docs/data-model.md. This module covers intake («поступление»), handover
 * («отдача»), «свои носители» (own media), the administrator card
 * correction (issue #28), plus the filtered card list and the «в наличии»
 * counter the interfaces read (issue #26).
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
  project: ProjectSelector;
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

/** The receipt columns an administrator may correct (issue #28). */
type EditableReceiptColumn =
  | 'mediaTypeId'
  | 'quantity'
  | 'projectId'
  | 'naming'
  | 'intakeDate'
  | 'intakeNote'
  | 'handoverDate'
  | 'handoverNote';

/**
 * The receipt values an edit may change: the issue #28 editable subset of
 * the stored row. `kind` is not among them — it is immutable after
 * creation (docs/data-model.md); `photoPath` belongs to the photo-replacement
 * slice (issue #32), the soft-delete stamps to the delete/restore slice
 * (issue #29), and the author ids are attribution the server sets, never
 * correctable input.
 */
type EditableReceiptValues = Partial<Pick<typeof receipts.$inferSelect, EditableReceiptColumn>>;

/** Everything the admin-correction operation needs; the caller validates the inputs. */
export interface EditReceiptCommand {
  /** The card to correct. */
  receiptId: number;
  /**
   * The provided corrections. Only keys present are considered: a key
   * absent from the object, or present with a value equal to the stored
   * one, changes nothing and logs nothing (issue #28).
   */
  changes: EditableReceiptValues;
  /** The authenticated administrator the correction is attributed to. */
  author: Member;
}

/**
 * Narrows a stored kind string to the schema's ReceiptKind union.
 *
 * Exported next to the shared row→card mapper (toReceiptCard) below,
 * which performs this narrowing: the check lives in one place, and a
 * module handling a stored kind outside the mapper can reuse it instead
 * of restating the union.
 */
export function isReceiptKind(value: string): value is ReceiptKind {
  return value === 'intake' || value === 'own_media';
}

/**
 * Checks that a media type exists in the reference list.
 *
 * The 400 status follows the request-body convention (see the note in
 * src/errors.ts): the id arrives inside the request body, so a missing
 * media type is a malformed request, not a missing path resource. The
 * path-side rename answers the same code with 404 (domain/media-types.ts).
 *
 * @param database The transaction scope to work in.
 * @param mediaTypeId The media type id from the form.
 * @throws HttpError 400 "media_type_not_found" when the id is not in the
 *   reference list.
 */
function requireExistingMediaTypeId(database: TransactionScope, mediaTypeId: number): void {
  const mediaType = database
    .select({ id: mediaTypes.id })
    .from(mediaTypes)
    .where(eq(mediaTypes.id, mediaTypeId))
    .get();
  if (mediaType === undefined) {
    throw new HttpError(400, 'media_type_not_found', `Media type ${mediaTypeId} does not exist`);
  }
}

/**
 * Enforces the batch-size invariant at the domain level.
 *
 * The route's zod schema and the schema CHECK reject quantity < 1 as well,
 * but the domain operations enforce it themselves so no caller can bypass
 * the invariant (spec #17: invariants hold at schema AND domain level).
 *
 * @param quantity The batch size from the form.
 * @throws HttpError 400 "validation_failed" when the quantity is below 1.
 */
function requireValidQuantity(quantity: number): void {
  if (quantity < 1) {
    throw new HttpError(400, 'validation_failed', 'Quantity must be at least 1');
  }
}

/** One field correction as it goes into the change log («было → стало»). */
interface FieldCorrection {
  /** The card field name, stored as the change-log field. */
  field: EditableReceiptColumn;
  /** «Было» — the previous value as text; null stays null. */
  oldValue: string | null;
  /** «Стало» — the new value as text; null stays null. */
  newValue: string | null;
}

/**
 * Records one field correction when the provided value differs from the
 * stored one (issue #28): the UPDATE column and the «было → стало»
 * change-log row. A field that is absent from the correction or provided
 * with an equal value produces nothing — the journal only carries real
 * changes, and the UPDATE only touches changed columns.
 *
 * @param field The card field being considered.
 * @param storedValue The value currently stored on the card.
 * @param providedValue The value from the correction body; undefined when
 *   the body did not provide the field.
 * @param updates The UPDATE values collected across the corrections.
 * @param corrections The change-log rows collected across the corrections.
 */
function considerFieldCorrection<K extends EditableReceiptColumn>(
  field: K,
  storedValue: (typeof receipts.$inferSelect)[K],
  providedValue: (typeof receipts.$inferSelect)[K] | undefined,
  updates: EditableReceiptValues,
  corrections: FieldCorrection[],
): void {
  if (providedValue === undefined || providedValue === storedValue) {
    return;
  }
  updates[field] = providedValue;
  corrections.push({
    field,
    oldValue: storedValue === null ? null : String(storedValue),
    newValue: providedValue === null ? null : String(providedValue),
  });
}

/**
 * One immutable change-log row to WRITE (glossary: «журнал изменений»).
 *
 * This is the insert input of insertChangeLogEntry — the write side of
 * the log. The read side (what the API answers with) is a different
 * shape, ChangeLogEntry in domain/change-log.ts, which adds the row id
 * and renames timestampUtc to timestamp; the two never mix.
 *
 * Lifecycle actions (created, handed_over, deleted, restored,
 * photo_replaced) leave the per-field values null; the 'edited' action
 * carries one row per changed field with the «было → стало» values.
 */
export interface ChangeLogWriteEntry {
  /** The card the entry belongs to. */
  receiptId: number;
  /** UTC, ISO 8601 — the moment of the action. */
  timestampUtc: string;
  /** Telegram user id of the member the action is attributed to. */
  authorId: number;
  /** The lifecycle action being recorded. */
  action: ChangeLogAction;
  /** Field name for 'edited' ('photo' for 'photo_replaced'); null otherwise. */
  field?: string | null;
  /** Previous value as text for 'edited'; null otherwise. */
  oldValue?: string | null;
  /** New value as text for 'edited'; null otherwise. */
  newValue?: string | null;
}

/**
 * Writes one immutable change-log entry (glossary: «журнал изменений»).
 *
 * Every card action records its entry (or entries — one per changed field
 * for admin corrections) in the same transaction as the action itself
 * (docs/data-model.md lifecycle). The log is INSERT-only: this module and
 * the change-log domain module never update or delete rows.
 *
 * @param database The transaction scope to work in.
 * @param entry The entry's receipt, timestamp (UTC), author, action, and
 *   optional per-field «было → стало» values.
 */
export function insertChangeLogEntry(database: TransactionScope, entry: ChangeLogWriteEntry): void {
  database
    .insert(changeLog)
    .values({
      receiptId: entry.receiptId,
      timestamp: entry.timestampUtc,
      authorId: entry.authorId,
      action: entry.action,
      field: entry.field ?? null,
      oldValue: entry.oldValue ?? null,
      newValue: entry.newValue ?? null,
    })
    .run();
}

/**
 * Writes one pending outbox row (docs/data-model.md: one message per
 * event, created in the same transaction as the action the chat
 * notification belongs to).
 *
 * @param database The transaction scope to work in.
 * @param row The row's event, receipt, and creation timestamp (UTC).
 */
function insertOutboxRow(
  database: TransactionScope,
  row: { event: OutboxEvent; receiptId: number; createdAtUtc: string },
): void {
  database
    .insert(outbox)
    .values({
      event: row.event,
      receiptId: row.receiptId,
      status: 'pending',
      attempts: 0,
      telegramMessageId: null,
      createdAt: row.createdAtUtc,
      sentAt: null,
    })
    .run();
}

/**
 * Maps a stored receipt row onto the public card shape.
 *
 * The single row→card mapper of the domain: every module that answers
 * with a card (the operations here, the admin lifecycle answers in
 * receipts-admin.ts, the photo replacement in receipts-photo.ts) builds
 * on it, so the card field list lives in one place and cannot drift.
 *
 * @param row The receipt row selected from the database.
 * @returns The card body.
 * @throws If the row carries a kind the schema CHECK should have excluded.
 */
export function toReceiptCard(row: typeof receipts.$inferSelect): ReceiptCard {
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
  requireValidQuantity(command.quantity);

  const createdAtUtc = new Date().toISOString();

  return database.transaction((tx) => {
    const projectId = resolveProjectId(tx, command.project, command.author.telegramUserId, createdAtUtc);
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

    insertChangeLogEntry(tx, {
      receiptId,
      timestampUtc: createdAtUtc,
      authorId: command.author.telegramUserId,
      action: 'created',
    });

    insertOutboxRow(tx, {
      event: 'intake',
      receiptId,
      createdAtUtc,
    });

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
  requireValidQuantity(command.quantity);

  const createdAtUtc = new Date().toISOString();

  return database.transaction((tx) => {
    // Existing projects only: resolveProjectId's existing branch answers
    // 400 "project_not_found" for a missing one.
    const projectId = resolveProjectId(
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

    insertChangeLogEntry(tx, {
      receiptId,
      timestampUtc: createdAtUtc,
      authorId: command.author.telegramUserId,
      action: 'created',
    });

    insertOutboxRow(tx, {
      event: 'own_media_handed_over',
      receiptId,
      createdAtUtc,
    });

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
 *   (decision #7); 409 "handover_not_allowed" when the card is not an
 *   intake card «в наличии» (glossary); any database failure rolls the
 *   whole transaction back.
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
    if (existingReceipt.kind !== 'intake' || existingReceipt.intakeDate === null) {
      // «Отдача» closes a «в наличии» card — a «поступление» with an intake
      // date and no handover date (glossary). «Свои носители» are born
      // handed over and never accept a handover mark whatever their dates:
      // their outbox event (own_media_handed_over) does not collide with
      // handed_over, so the schema's UNIQUE backstop would not fire here.
      throw new HttpError(
        409,
        'handover_not_allowed',
        `Receipt ${command.receiptId} is not an intake card and cannot be handed over`,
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

    insertChangeLogEntry(tx, {
      receiptId: command.receiptId,
      timestampUtc: handoverTimestampUtc,
      authorId: command.author.telegramUserId,
      action: 'handed_over',
    });

    insertOutboxRow(tx, {
      event: 'handed_over',
      receiptId: command.receiptId,
      createdAtUtc: handoverTimestampUtc,
    });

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
 * Corrects the fields of an existing card (issue #28, spec story 13–14):
 * an administrator fixes participant mistakes in any card field, including
 * the business dates. One transaction: the card row is loaded, the diff
 * between the provided values and the stored values is computed, only the
 * changed columns are updated, and the change journal (glossary:
 * «журнал изменений») gains one «edited» row per changed field with the
 * «было → стало» values, the correcting administrator as author, and the
 * edit time. Fields absent from the command, or provided with an equal
 * value, produce no rows; a correction that changes nothing still answers
 * with the unchanged card.
 *
 * `kind` is not among the correctable fields — it is immutable after
 * creation (docs/data-model.md); the route's strict body schema rejects
 * it. An 'own_media' card keeps intakeDate and naming empty (docs/
 * data-model.md: intake_date is NULL only for own media, and naming is
 * never filled for it), so an edit that provides either field is rejected
 * with 400 validation_failed; intake cards are unaffected.
 *
 * Unified rule for administrator card operations (this edit, the delete/
 * restore lifecycle in receipts-admin.ts, and the photo replacement in
 * receipts-photo.ts): they work on deleted cards too — administrators see
 * deleted cards, and the only operation restricted to live cards is
 * handover, a participant action (decision #3 hides deleted cards from
 * participants only).
 *
 * @param database The database to run the transaction on.
 * @param command The validated correction command.
 * @returns The updated receipt card.
 * @throws HttpError 404 "receipt_not_found" when the card does not exist;
 *   400 "media_type_not_found" when the provided media type is not in the
 *   reference list; 400 "project_not_found" when the provided project does
 *   not exist; 400 "validation_failed" when the provided quantity is below
 *   1 or an own-media card is given intakeDate or naming; any database
 *   failure rolls the whole transaction back.
 */
export function editReceipt(database: AppDatabase, command: EditReceiptCommand): ReceiptCard {
  // Domain-level backstop for the batch-size invariant (spec #17:
  // invariants hold at schema AND domain level), the same check the
  // creating operations run; the route's zod schema rejects quantity < 1
  // first.
  if (command.changes.quantity !== undefined) {
    requireValidQuantity(command.changes.quantity);
  }

  const editedAtUtc = new Date().toISOString();

  return database.transaction((tx) => {
    const existingReceipt = tx
      .select()
      .from(receipts)
      .where(eq(receipts.id, command.receiptId))
      .get();
    if (existingReceipt === undefined) {
      throw new HttpError(404, 'receipt_not_found', `Receipt ${command.receiptId} does not exist`);
    }
    // Unified administrator rule (see the docstring above): deleted cards
    // stay editable — administrators may edit them.

    // Own-media shape guard (docs/data-model.md: intake_date and naming are
    // NULL only for 'own_media', and naming is never filled for it): an
    // own-media card keeps both fields empty, so an edit that gives either
    // one a value is rejected instead of breaking the shape. An empty
    // naming normalizes to null at the route, which keeps the shape and is
    // therefore accepted (it changes nothing).
    if (existingReceipt.kind === 'own_media') {
      if (command.changes.intakeDate !== undefined) {
        throw new HttpError(
          400,
          'validation_failed',
          `Receipt ${command.receiptId} is own media: intakeDate stays empty (docs/data-model.md)`,
        );
      }
      if (command.changes.naming !== undefined && command.changes.naming !== null) {
        throw new HttpError(
          400,
          'validation_failed',
          `Receipt ${command.receiptId} is own media: naming stays empty (docs/data-model.md)`,
        );
      }
    }

    // Reference checks run inside the transaction, like the creating
    // operations, so a correction can never point at a missing reference.
    if (command.changes.mediaTypeId !== undefined) {
      requireExistingMediaTypeId(tx, command.changes.mediaTypeId);
    }
    if (command.changes.projectId !== undefined) {
      // The existing branch of resolveProjectId answers 400
      // "project_not_found" for a missing project — the same code the
      // intake and own-media forms produce.
      resolveProjectId(
        tx,
        { kind: 'existing', projectId: command.changes.projectId },
        command.author.telegramUserId,
        editedAtUtc,
      );
    }

    // The diff: only provided fields that differ from the stored value are
    // updated and logged (issue #28 — no rows for unchanged fields).
    const updates: EditableReceiptValues = {};
    const corrections: FieldCorrection[] = [];
    considerFieldCorrection('mediaTypeId', existingReceipt.mediaTypeId, command.changes.mediaTypeId, updates, corrections);
    considerFieldCorrection('quantity', existingReceipt.quantity, command.changes.quantity, updates, corrections);
    considerFieldCorrection('projectId', existingReceipt.projectId, command.changes.projectId, updates, corrections);
    considerFieldCorrection('naming', existingReceipt.naming, command.changes.naming, updates, corrections);
    considerFieldCorrection('intakeDate', existingReceipt.intakeDate, command.changes.intakeDate, updates, corrections);
    considerFieldCorrection('intakeNote', existingReceipt.intakeNote, command.changes.intakeNote, updates, corrections);
    considerFieldCorrection('handoverDate', existingReceipt.handoverDate, command.changes.handoverDate, updates, corrections);
    considerFieldCorrection('handoverNote', existingReceipt.handoverNote, command.changes.handoverNote, updates, corrections);

    if (corrections.length > 0) {
      tx.update(receipts)
        .set(updates)
        .where(eq(receipts.id, command.receiptId))
        .run();

      // One «edited» row per changed field, all sharing the request's
      // single «now» (docs/data-model.md lifecycle). An edit has no outbox
      // event: only the three lifecycle events exist.
      for (const correction of corrections) {
        insertChangeLogEntry(tx, {
          receiptId: command.receiptId,
          timestampUtc: editedAtUtc,
          authorId: command.author.telegramUserId,
          action: 'edited',
          field: correction.field,
          oldValue: correction.oldValue,
          newValue: correction.newValue,
        });
      }
    }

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
 * Reads the receipt row the viewer is allowed to see (decision #3): a
 * missing row, or a deleted row read by a non-administrator, is
 * "invisible" — null. This is the single place the soft-delete
 * visibility rule lives: the card read (getReceiptById) and the extended
 * detail read (getReceiptCardDetail) both go through it, so the two
 * answers can never diverge about who sees what.
 *
 * @param database The database to query.
 * @param receiptId The card id to read.
 * @param viewer The authenticated member reading the card.
 * @returns The stored row, or null when the card does not exist or is
 *   hidden from the viewer.
 */
function findVisibleReceiptRow(
  database: AppDatabase,
  receiptId: number,
  viewer: Member,
): typeof receipts.$inferSelect | null {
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
  return row;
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
  const row = findVisibleReceiptRow(database, receiptId, viewer);
  return row === null ? null : toReceiptCard(row);
}

/**
 * A receipt card as the detail endpoint exposes it (issue #50): the
 * public card plus the two facts the admin card screen needs beyond the
 * create/edit answers — the soft-delete stamp (the source of the
 * «удалён» marker; participants only ever receive null because a deleted
 * card stays invisible to them, decision #3) and the display names of
 * the intake and handover authors (the «дата и автор поступления /
 * отдачи» fields; the list endpoint's single authorName does not cover
 * the card's two author facts).
 */
export interface ReceiptCardDetail extends ReceiptCard {
  /** Soft-delete stamp (UTC, ISO 8601); null while the card is in the registry. */
  deletedAt: string | null;
  /**
   * Display name of the intake author (the issue #71 format), or null
   * for «свои носители» cards, which are born handed over with no intake
   * author.
   */
  intakeAuthorName: string | null;
  /** Display name of the handover author, or null while the card is «в наличии». */
  handoverAuthorName: string | null;
}

/**
 * Resolves one author id to its display name; a null author id stays
 * null (the card simply has no author of that role).
 *
 * @param authorId The author id from the receipt row, or null.
 * @param authorNameByUserId The batched display names of the read.
 * @param receiptId The card the author belongs to (error message).
 * @param authorRole 'intake' or 'handover' (error message).
 * @returns The display name, or null for a null author id.
 * @throws Plain Error when a non-null author id has no directory row —
 *   unreachable while the data model holds (same stance as listReceipts).
 */
function authorNameForRole(
  authorId: number | null,
  authorNameByUserId: Map<number, string>,
  receiptId: number,
  authorRole: 'intake' | 'handover',
): string | null {
  if (authorId === null) {
    return null;
  }
  const authorName = authorNameByUserId.get(authorId);
  if (authorName === undefined) {
    throw new Error(
      `${authorRole} author ${authorId} of receipt ${receiptId} is missing from the users directory`,
    );
  }
  return authorName;
}

/**
 * Reads one receipt card with the issue #50 detail extension: the card
 * plus its soft-delete stamp and the display names of its intake and
 * handover authors, resolved in one batched lookup against the users
 * directory (the shared buildAuthorNameByUserId machinery — the same
 * names the card list and the change journal show).
 *
 * Visibility is NOT restated: the row comes from findVisibleReceiptRow,
 * the single place the decision #3 rule lives, so a deleted card stays
 * invisible to participants (the route answers those with 404) and the
 * role enforcement cannot weaken here.
 *
 * @param database The database to query.
 * @param receiptId The card id to read.
 * @param viewer The authenticated member reading the card.
 * @returns The extended card, or null when it does not exist or is hidden
 *   from the viewer.
 */
export function getReceiptCardDetail(
  database: AppDatabase,
  receiptId: number,
  viewer: Member,
): ReceiptCardDetail | null {
  const row = findVisibleReceiptRow(database, receiptId, viewer);
  if (row === null) {
    return null;
  }
  const authorNameByUserId = buildAuthorNameByUserId(
    database,
    [row.intakeAuthorId, row.handoverAuthorId].filter(
      (authorId): authorId is number => authorId !== null,
    ),
  );
  return {
    ...toReceiptCard(row),
    deletedAt: row.deletedAt,
    intakeAuthorName: authorNameForRole(row.intakeAuthorId, authorNameByUserId, row.id, 'intake'),
    handoverAuthorName: authorNameForRole(row.handoverAuthorId, authorNameByUserId, row.id, 'handover'),
  };
}

/**
 * The «в наличии» counter the main screen shows (issue #26, decision #5):
 * «В наличии: N поступлений · M проектов».
 *
 * «В наличии» is derived from dates, never stored (glossary): an intake
 * with an intake date and no handover date. N counts those cards; M counts
 * the distinct projects they belong to. Softly deleted cards are «удалён»,
 * not «в наличии», so they never count.
 */
export interface InStockCounter {
  /** Number of «в наличии» intakes (N in the counter wording). */
  receiptsInStock: number;
  /** Number of projects with at least one «в наличии» intake (M). */
  projectsInStock: number;
}

/**
 * The filters the card list accepts (issue #26, decision #5): the project
 * and date ranges the mini app's registry filters by. Every filter is
 * optional; absent filters do not restrict the list. Date bounds are
 * inclusive 'YYYY-MM-DD' business dates; a card whose date is NULL never
 * matches a range on that date.
 */
export interface ReceiptListFilter {
  /** Restrict the list to the cards of this project. */
  projectId?: number;
  /** Earliest intake date, inclusive. */
  intakeDateFrom?: string;
  /** Latest intake date, inclusive. */
  intakeDateTo?: string;
  /** Earliest handover date, inclusive. */
  handoverDateFrom?: string;
  /** Latest handover date, inclusive. */
  handoverDateTo?: string;
}

/**
 * A card as the list endpoint exposes it (issue #26): the card plus its
 * soft-delete stamp. Participants never receive deleted cards, so their
 * items always carry deletedAt = null; administrators see deleted cards
 * marked, which the admin registry (issue #49) renders as such.
 */
export interface ReceiptListItem extends ReceiptCard {
  /** Soft-delete stamp (UTC, ISO 8601); null while the card is in the registry. */
  deletedAt: string | null;
  /**
   * Display name of the card's author, resolved from the users directory
   * (issue #71): `firstName (@username)` when the user has a Telegram
   * username, plain `firstName` when it is null. The username disambiguates
   * members who share a first name; the label degrades gracefully without
   * one.
   *
   * One label per card, as the card view (story 12) needs: an intake card
   * shows its intake author — also after handover, which adds the handover
   * author as a separate fact — while «свои носители» cards are born handed
   * over with no intake author, so their author is the handover author.
   */
  authorName: string;
}

/**
 * Formats a users-directory row into the display author name (issue
 * #71): `firstName (@username)` when the user has a Telegram username,
 * plain `firstName` when it is null.
 *
 * Shared with the change journal (issue #53, domain/change-log.ts) so
 * the card list and the journal label authors identically.
 *
 * @param directoryUser The users-directory row of the author.
 * @returns The display name the card list and the journal expose.
 */
export function formatAuthorName(directoryUser: { firstName: string; username: string | null }): string {
  return directoryUser.username === null
    ? directoryUser.firstName
    : `${directoryUser.firstName} (@${directoryUser.username})`;
}

/**
 * Resolves the display author names of a set of author ids in one
 * batched lookup against the users directory (issues #53/#71) — the
 * shared machinery every author-name read builds on: the card list
 * (listReceipts below), the change journal (domain/change-log.ts), and
 * the card detail read (getReceiptCardDetail). All three answers label
 * authors identically through formatAuthorName.
 *
 * @param database The database to query.
 * @param authorIds The author ids referenced by the rows; duplicates are
 *   collapsed into one directory lookup.
 * @returns A map from author id to display name (`firstName (@username)`
 *   or plain `firstName`). An id with no users-directory row is absent
 *   from the map; the caller decides how to treat the gap (the reads so
 *   far treat it as an unreachable data-model breach).
 */
export function buildAuthorNameByUserId(database: AppDatabase, authorIds: number[]): Map<number, string> {
  const uniqueAuthorIds = [...new Set(authorIds)];
  if (uniqueAuthorIds.length === 0) {
    return new Map();
  }
  const directoryUsers = database
    .select({
      telegramUserId: users.telegramUserId,
      firstName: users.firstName,
      username: users.username,
    })
    .from(users)
    .where(inArray(users.telegramUserId, uniqueAuthorIds))
    .all();
  return new Map(
    directoryUsers.map((directoryUser) => [
      directoryUser.telegramUserId,
      formatAuthorName(directoryUser),
    ]),
  );
}

/**
 * Lists receipt cards matching a filter, newest first (issue #26).
 *
 * Soft-delete visibility follows decision #3, the same rule as the card
 * read: deleted cards are invisible to participants and visible to
 * administrators.
 *
 * Every item carries its display author name (issue #71), resolved in one
 * batched lookup against the users directory: the intake author, or the
 * handover author for «свои носители» cards, which are born handed over
 * with no intake author.
 *
 * @param database The database to query.
 * @param filter The validated list filters; absent keys do not restrict.
 * @param viewer The authenticated member reading the list.
 * @returns The matching cards, newest first (creation time, id as tie-break).
 * @throws Plain Error when an author id has no directory row — unreachable
 *   while the data model holds: every card records an author at creation
 *   and the users foreign key keeps the directory row alive (same pattern
 *   as the admin flag read in the Telegram member resolver).
 */
export function listReceipts(
  database: AppDatabase,
  filter: ReceiptListFilter,
  viewer: Member,
): ReceiptListItem[] {
  const conditions = [];
  if (!viewer.isAdmin) {
    conditions.push(isNull(receipts.deletedAt));
  }
  if (filter.projectId !== undefined) {
    conditions.push(eq(receipts.projectId, filter.projectId));
  }
  if (filter.intakeDateFrom !== undefined) {
    conditions.push(gte(receipts.intakeDate, filter.intakeDateFrom));
  }
  if (filter.intakeDateTo !== undefined) {
    conditions.push(lte(receipts.intakeDate, filter.intakeDateTo));
  }
  if (filter.handoverDateFrom !== undefined) {
    conditions.push(gte(receipts.handoverDate, filter.handoverDateFrom));
  }
  if (filter.handoverDateTo !== undefined) {
    conditions.push(lte(receipts.handoverDate, filter.handoverDateTo));
  }
  const rows = database
    .select()
    .from(receipts)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(receipts.createdAt), desc(receipts.id))
    .all();

  // Resolve the display author names in one batched lookup (issue #71):
  // an intake card is attributed to its intake author; «свои носители»
  // have no intake author, so their author is the handover author.
  const authorIds = [
    ...new Set(
      rows
        .map((row) => row.intakeAuthorId ?? row.handoverAuthorId)
        .filter((authorId): authorId is number => authorId !== null),
    ),
  ];
  const authorNameByUserId = buildAuthorNameByUserId(database, authorIds);

  return rows.map((row) => {
    const authorId = row.intakeAuthorId ?? row.handoverAuthorId;
    const authorName = authorId === null ? undefined : authorNameByUserId.get(authorId);
    if (authorName === undefined) {
      throw new Error(`Author of receipt ${row.id} is missing from the users directory`);
    }
    return { ...toReceiptCard(row), deletedAt: row.deletedAt, authorName };
  });
}

/**
 * Computes the «в наличии» counter over the whole registry (issue #26).
 *
 * The counter is the registry summary the main screen shows after every
 * action; it is not affected by list filters. Cards are selected by their
 * dates — the only source of status (decision: statuses are derived, never
 * stored).
 *
 * @param database The database to query.
 * @returns The counter: how many «в наличии» intakes there are, and how
 *   many projects they belong to.
 */
export function getInStockCounter(database: AppDatabase): InStockCounter {
  const inStockRows = database
    .select({ projectId: receipts.projectId })
    .from(receipts)
    .where(
      and(
        isNotNull(receipts.intakeDate),
        isNull(receipts.handoverDate),
        isNull(receipts.deletedAt),
      ),
    )
    .all();
  return {
    receiptsInStock: inStockRows.length,
    projectsInStock: new Set(inStockRows.map((row) => row.projectId)).size,
  };
}