import { desc, eq, inArray } from 'drizzle-orm';
import type { Member } from '../auth/member.js';
import type { AppDatabase } from '../db/client.js';
import { changeLog, users, type ChangeLogAction } from '../db/schema.js';
import { formatAuthorName, getReceiptById } from './receipts.js';

/**
 * Change-log reads (issue #27, glossary: «журнал изменений»).
 *
 * The change log is INSERT-only at the application level: rows are written
 * by the card operations in domain/receipts.ts inside the same transaction
 * as the action itself, and no code path ever updates or deletes a
 * change_log row. This module reads the log and must stay read-only — a
 * future action that needs to record something adds an INSERT next to the
 * action, never an UPDATE or DELETE here.
 *
 * Card history (GET /api/receipts/:id/log) follows the card-read rule
 * already implemented in getReceiptById (decision #3): any authenticated
 * member sees the history of a card in the registry; a deleted card's
 * history is visible to administrators only, and everyone else gets the
 * same "does not exist" answer as the card read, so existence is not
 * leaked. The global journal (GET /api/change-log) is administrator-only;
 * that guard lives on the route, not here.
 *
 * Both reads resolve every entry's author display name in one batched
 * lookup against the users directory (issue #53), so the journal screen
 * and the card history show the «автор» without a second round trip —
 * the same formatAuthorName pattern the card list uses (issue #71).
 */

/** One change-log entry as the API exposes it (issue #27). */
export interface ChangeLogEntry {
  /** Change-log row id; also the append order across the whole journal. */
  id: number;
  /** The card the entry belongs to; lets clients link it back. */
  receiptId: number;
  /** When the action happened, UTC ISO 8601. */
  timestamp: string;
  /** Telegram user id of the member the action is attributed to. */
  authorId: number;
  /**
   * Display name of the author, resolved from the users directory in one
   * batched lookup per read (issue #53, the issue #71 format):
   * `firstName (@username)` when the user has a Telegram username, plain
   * `firstName` when it is null. The journal screen shows this as the
   * «автор» column without a second round trip.
   */
  authorName: string;
  /** One of: created, handed_over, edited, deleted, restored, photo_replaced. */
  action: ChangeLogAction;
  /** Field name for 'edited' (e.g. 'quantity', 'intakeDate'); null otherwise. */
  field: string | null;
  /** «Было» — the field value before an edit; null unless a field was edited. */
  oldValue: string | null;
  /** «Стало» — the field value after an edit; null unless a field was edited. */
  newValue: string | null;
}

/** Narrows a stored action string to the schema's ChangeLogAction union. */
function isChangeLogAction(value: string): value is ChangeLogAction {
  return (
    value === 'created' ||
    value === 'handed_over' ||
    value === 'edited' ||
    value === 'deleted' ||
    value === 'restored' ||
    value === 'photo_replaced'
  );
}

/**
 * Maps a stored change-log row onto the public entry shape.
 *
 * @param row The change-log row selected from the database.
 * @param authorNameByUserId The batched display names resolved for the
 *   read's authors (buildAuthorNameByUserId).
 * @returns The entry body.
 * @throws If the row carries an action the schema CHECK should have
 *   excluded, or the author has no users-directory row.
 */
function toChangeLogEntry(
  row: typeof changeLog.$inferSelect,
  authorNameByUserId: Map<number, string>,
): ChangeLogEntry {
  if (!isChangeLogAction(row.action)) {
    throw new Error(`Change-log row ${row.id} carries an unknown action "${row.action}"`);
  }
  const authorName = authorNameByUserId.get(row.authorId);
  if (authorName === undefined) {
    throw new Error(
      `Author ${row.authorId} of change-log entry ${row.id} is missing from the users directory`,
    );
  }
  return {
    id: row.id,
    receiptId: row.receiptId,
    timestamp: row.timestamp,
    authorId: row.authorId,
    authorName,
    action: row.action,
    field: row.field,
    oldValue: row.oldValue,
    newValue: row.newValue,
  };
}

/**
 * Resolves the display author names of a set of change-log rows in one
 * batched lookup against the users directory (issue #53) — the same
 * pattern listReceipts uses for the card list (issue #71), sharing the
 * formatAuthorName helper so both answers label authors identically.
 *
 * @param database The database to query.
 * @param authorIds The author ids referenced by the rows; duplicates are
 *   collapsed into one directory lookup.
 * @returns A map from author id to display name (`firstName (@username)`
 *   or plain `firstName`).
 */
function buildAuthorNameByUserId(database: AppDatabase, authorIds: number[]): Map<number, string> {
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
 * Reads the change history of one card (issue #27).
 *
 * @param database The database to query.
 * @param receiptId The card whose history to read.
 * @param viewer The authenticated member reading the history.
 * @returns The card's entries, newest first (timestamp, row id as
 *   tie-break for actions that share a millisecond), each carrying its
 *   author's display name (issue #53); null when the card does not exist
 *   or is hidden from the viewer (deleted and the viewer is not an
 *   administrator) — the route answers those with the same 404 as the
 *   card read, so existence is not leaked (decision #3).
 */
export function getReceiptChangeHistory(
  database: AppDatabase,
  receiptId: number,
  viewer: Member,
): ChangeLogEntry[] | null {
  // Visibility reuses the card-read rule instead of restating it, so the
  // history can never diverge from what getReceiptById/listReceipts show.
  const card = getReceiptById(database, receiptId, viewer);
  if (card === null) {
    return null;
  }
  const rows = database
    .select()
    .from(changeLog)
    .where(eq(changeLog.receiptId, receiptId))
    .orderBy(desc(changeLog.timestamp), desc(changeLog.id))
    .all();
  const authorNameByUserId = buildAuthorNameByUserId(
    database,
    rows.map((row) => row.authorId),
  );
  return rows.map((row) => toChangeLogEntry(row, authorNameByUserId));
}

/**
 * Reads the global change journal across every card (issue #27).
 *
 * Administrator-only: the route composes the requireAdmin guard, so this
 * function never sees a participant request. Entries of deleted cards are
 * included — the journal is read by administrators only, and deleted cards
 * are visible to administrators (decision #3).
 *
 * @param database The database to query.
 * @returns Every change-log entry, newest first (timestamp, row id as
 *   tie-break), each carrying its author's display name resolved in one
 *   batched lookup (issue #53). The full list; pagination is not provided
 *   at this scale.
 */
export function getChangeJournal(database: AppDatabase): ChangeLogEntry[] {
  const rows = database
    .select()
    .from(changeLog)
    .orderBy(desc(changeLog.timestamp), desc(changeLog.id))
    .all();
  const authorNameByUserId = buildAuthorNameByUserId(
    database,
    rows.map((row) => row.authorId),
  );
  return rows.map((row) => toChangeLogEntry(row, authorNameByUserId));
}