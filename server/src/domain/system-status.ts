import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { mediaTypes, outbox, projects, receipts, type OutboxEvent } from '../db/schema.js';

/**
 * System-status reads (ticket #57, spec #20, stories 20–21).
 *
 * The outbox slice of the system's health: one row per chat
 * notification the sender works on (docs/data-model.md — the outbox
 * table has existed since issue #12; this module only reads it). The
 * join pulls the receipt's project and media-type names so the
 * system-status screen renders every row without extra round trips —
 * the same join the sender performs for its captions
 * (telegram/outbox-sender.ts).
 *
 * Ordering puts the delivery problems first: failed rows answer
 * before pending ones, pending before sent, so an administrator sees
 * undelivered notifications immediately (story 21); within one status
 * the rows are newest first (creation time, row id as tie-break), the
 * convention every other list endpoint follows.
 *
 * This module is read-only like domain/change-log.ts: the sender owns
 * every write to the outbox. Ticket #68 extended the system-status
 * surface with the backup-mark read — a file read, so it landed as the
 * sibling module domain/backup-mark.ts; this module stays the domain
 * read of the notification slice only.
 */

/**
 * The delivery statuses an outbox row carries (docs/data-model.md);
 * mirrors the outbox_status_valid CHECK constraint. The words are the
 * domain's own terms — GLOSSARY.md does not translate them.
 */
export type OutboxStatus = 'pending' | 'sent' | 'failed';

/**
 * One outbox notification as the API exposes it (ticket #57): the
 * delivery bookkeeping plus the card reference, resolved so the screen
 * needs no further lookups.
 */
export interface SystemStatusNotification {
  /** Outbox row id; also the append order across the whole outbox. */
  id: number;
  /** The chat-notification event the row carries (decision #5). */
  event: OutboxEvent;
  /** One of: pending, sent, failed. */
  status: OutboxStatus;
  /** Delivery attempts recorded for the row (issue #37). */
  attempts: number;
  /** The card the notification belongs to; lets clients link it back. */
  receiptId: number;
  /** Display name of the card's project (glossary: «Проект»). */
  projectName: string;
  /** Name of the card's media type (glossary: «Носитель»). */
  mediaTypeName: string;
  /** When the notification was queued, UTC ISO 8601. */
  createdAt: string;
  /** When the sender delivered it, UTC ISO 8601; null while undelivered. */
  sentAt: string | null;
}

/**
 * Display priority of the delivery statuses: failed rows answer first
 * (the screen's reason to exist — story 21), then pending (not yet
 * delivered), then sent (done).
 */
const STATUS_DELIVERY_RANK: Readonly<Record<OutboxStatus, number>> = {
  failed: 0,
  pending: 1,
  sent: 2,
};

/** Narrows a stored status string to the OutboxStatus union. */
function isOutboxStatus(value: string): value is OutboxStatus {
  return value === 'pending' || value === 'sent' || value === 'failed';
}

/**
 * Narrows a stored event string to the schema's OutboxEvent union.
 *
 * Mirrors the sender's narrowing (telegram/outbox-sender.ts) without
 * importing its private helper: a domain read must not depend on the
 * sender module.
 *
 * @param value The stored event text.
 * @returns True when the value is one of the three known events.
 */
function isOutboxEvent(value: string): value is OutboxEvent {
  return (
    value === 'intake' || value === 'handed_over' || value === 'own_media_handed_over'
  );
}

/**
 * Maps one joined outbox row onto the public notification shape.
 *
 * @param row The outbox row selected with its card references.
 * @returns The notification body.
 * @throws If the row carries a status or event the schema CHECK should
 *   have excluded; throwing keeps a schema drift from ever being shown
 *   as a wrong-looking row (the same defensive style the sender uses).
 */
function toSystemStatusNotification(row: {
  id: number;
  event: string;
  status: string;
  attempts: number;
  receiptId: number;
  projectName: string;
  mediaTypeName: string;
  createdAt: string;
  sentAt: string | null;
}): SystemStatusNotification {
  if (!isOutboxStatus(row.status)) {
    throw new Error(`Outbox row ${row.id} carries an unknown status "${row.status}"`);
  }
  if (!isOutboxEvent(row.event)) {
    throw new Error(`Outbox row ${row.id} carries an unknown event "${row.event}"`);
  }
  return {
    id: row.id,
    event: row.event,
    status: row.status,
    attempts: row.attempts,
    receiptId: row.receiptId,
    projectName: row.projectName,
    mediaTypeName: row.mediaTypeName,
    createdAt: row.createdAt,
    sentAt: row.sentAt,
  };
}

/**
 * Lists every outbox notification for the system-status screen
 * (ticket #57).
 *
 * Administrator-only: the route composes the requireAdmin guard, so
 * this function never sees a participant request. Rows of deleted
 * cards are included — the notification history outlives the card, and
 * deleted cards are visible to administrators (decision #3).
 *
 * @param database The database to query.
 * @returns Every outbox row, failed first (then pending, then sent),
 *   within one status newest first (creation time, row id as tie-break).
 *   The full list; pagination is not provided at this scale.
 */
export function listOutboxNotifications(database: AppDatabase): SystemStatusNotification[] {
  const rows = database
    .select({
      id: outbox.id,
      event: outbox.event,
      status: outbox.status,
      attempts: outbox.attempts,
      receiptId: outbox.receiptId,
      projectName: projects.name,
      mediaTypeName: mediaTypes.name,
      createdAt: outbox.createdAt,
      sentAt: outbox.sentAt,
    })
    .from(outbox)
    .innerJoin(receipts, eq(outbox.receiptId, receipts.id))
    .innerJoin(projects, eq(receipts.projectId, projects.id))
    .innerJoin(mediaTypes, eq(receipts.mediaTypeId, mediaTypes.id))
    .all();

  return rows
    .map(toSystemStatusNotification)
    .sort((left, right) => {
      const rankDifference =
        STATUS_DELIVERY_RANK[left.status] - STATUS_DELIVERY_RANK[right.status];
      if (rankDifference !== 0) {
        return rankDifference;
      }
      // All timestamps are the same fixed-shape UTC ISO 8601 strings, so
      // the lexicographic comparison is the chronological one; newest
      // first, with the row id as the deterministic tie-break.
      if (left.createdAt !== right.createdAt) {
        return left.createdAt < right.createdAt ? 1 : -1;
      }
      return right.id - left.id;
    });
}