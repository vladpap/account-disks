/**
 * The outbox sender worker (issue #36).
 *
 * This is the second half of the outbox promise (issue #18, decision #9):
 * receipt actions write `pending` rows in the same transaction as the card,
 * and this worker drains them into the group chat so no notification is
 * lost. It runs in the server process (ADR 0001) and is driven purely by
 * database state — never by process memory — so `pending` rows survive a
 * restart and are re-sent by the next cycle.
 *
 * Each event becomes EXACTLY ONE message (decision #5): the receipt's photo
 * uploaded multipart from its absolute local path, plus one caption line
 * built by ./outbox-caption.ts. Old messages are never edited; the sender
 * only ever calls the two send operations, so there is no edit path at all.
 *
 * Scope of THIS ticket (#36): deliver, mark `sent`, and on any send failure
 * leave the row `pending` and log it. The attempts counter, the 429
 * `retry_after` wait, and the `failed` status after ten attempts belong to
 * issue #37 and are deliberately NOT implemented here.
 */
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { AppDatabase } from '../db/client.js';
import { mediaTypes, outbox, projects, receipts, type OutboxEvent } from '../db/schema.js';
import type { TelegramClient } from './client.js';
import type { Clock } from './clock.js';
import { buildOutboxEventCaption } from './outbox-caption.js';

/**
 * The Bot API caption length limit (issue #18, decision #9). Event strings
 * are short by construction, but the sender owns the guard so an oversized
 * caption can never be handed to Telegram.
 */
const MAX_TELEGRAM_CAPTION_LENGTH = 1024;

/**
 * The event values the outbox_event_valid CHECK allows. The schema stores
 * `event` as plain text, so the sender narrows it with this list instead of
 * trusting the column type.
 */
const OUTBOX_EVENT_VALUES: readonly string[] = [
  'intake',
  'handed_over',
  'own_media_handed_over',
];

/** Everything the sender needs from its environment, injected (issue #33). */
export interface OutboxSenderDependencies {
  /** Drizzle database; the worker reads and updates `outbox` through it. */
  database: AppDatabase;
  /** The one Telegram client; tests substitute the fake (decision #15). */
  telegramClient: TelegramClient;
  /**
   * Root directory the `photos/` tree lives under; the sender joins it with
   * each receipt's relative photo_path to get the absolute path the client
   * requires.
   */
  photoStorageDirectory: string;
  /** Source of "now" for the sent_at timestamp (issue #33). */
  clock: Clock;
  /** Structured JSON logger for send results and failures (decision #16). */
  logger: FastifyBaseLogger;
}

/** What one drain cycle accomplished; for production observability. */
export interface OutboxCycleSummary {
  /** Pending rows the cycle examined, in created_at order. */
  examinedCount: number;
  /** Rows delivered and marked `sent`. */
  sentCount: number;
  /** Rows whose send failed; left `pending` and logged (issue #36). */
  failedCount: number;
}

/** The outbox sender worker. */
export interface OutboxSender {
  /**
   * Drains every `pending` outbox row once, in created_at order (id as the
   * tie-breaker for determinism), sending each as one message.
   *
   * @returns A summary of how many rows were examined, sent, and failed.
   * @throws If selecting the pending rows fails (a database problem); the
   *   production loop catches this and retries on the next cycle. Per-row
   *   send failures do NOT throw — the row stays pending and is logged.
   */
  runCycle(): Promise<OutboxCycleSummary>;
}

/** Options for the production drain loop (issue #36). */
export interface OutboxSenderWorkerOptions {
  /** Delay between drain cycles, in milliseconds. */
  intervalMs: number;
  /** Logger for loop-level failures, such as a database error during select. */
  logger: FastifyBaseLogger;
}

/** A running production drain loop, with a handle to stop it. */
export interface OutboxSenderWorker {
  /**
   * Stops the loop: no further drain cycles are scheduled. A cycle already
   * in flight is allowed to finish; its sends are committed per row.
   */
  stop(): Promise<void>;
}

/**
 * Starts the production drain loop around a sender (issue #36).
 *
 * The loop drains once immediately — so `pending` rows left by a previous
 * process go out without waiting for the first interval (restart safety,
 * issue #18 decision #9) — and then once per `intervalMs`. A cycle that
 * throws (a database problem, not a per-row send failure) is logged and the
 * loop keeps going, so one bad drain never stalls delivery forever.
 *
 * This is production plumbing: it owns the real timer. Tests call
 * runCycle directly and drive this helper with fake timers, so no test
 * depends on real time.
 *
 * @param sender The worker whose runCycle is drained on each tick.
 * @param options The drain interval and the logger for loop failures.
 * @returns A handle whose stop() ends the loop.
 */
export function startOutboxSenderWorker(
  sender: OutboxSender,
  options: OutboxSenderWorkerOptions,
): OutboxSenderWorker {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let inFlightCycle: Promise<void> | null = null;

  const drainOnceAndReschedule = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    try {
      await sender.runCycle();
    } catch (error) {
      // A drain-level failure (the select itself) must not kill the worker;
      // the next cycle retries. Per-row send failures never reach here —
      // runCycle catches those and leaves the row pending (issue #36).
      options.logger.error({ err: error }, 'Outbox drain cycle failed; retrying next cycle');
    }
    if (!stopped) {
      timer = setTimeout(() => void drainOnceAndReschedule(), options.intervalMs);
    }
  };

  const startCycle = (): void => {
    inFlightCycle = drainOnceAndReschedule().finally(() => {
      inFlightCycle = null;
    });
  };

  // Kick off the first drain immediately (restart safety), without blocking
  // the caller; the returned handle lets the entry point stop the loop.
  startCycle();

  return {
    async stop(): Promise<void> {
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      // Let a drain already in flight finish before the caller tears the
      // database down, so shutdown never closes the DB mid-cycle.
      if (inFlightCycle !== null) {
        await inFlightCycle;
      }
    },
  };
}

/** One pending outbox row joined with everything the message needs. */
interface PendingOutboxRow {
  /** Outbox row id, used to write the sent bookkeeping back. */
  id: number;
  /** Raw event text; narrowed to OutboxEvent before use. */
  event: string;
  /** The receipt's relative photo path, or null when the card has none. */
  photoPath: string | null;
  /** Display name of the receipt's project (glossary: "Проект"). */
  projectName: string;
  /** Name of the receipt's media type (glossary: "Носитель"). */
  mediaTypeName: string;
}

/**
 * Selects every pending outbox row joined with its receipt, project, and
 * media type, ordered by created_at with id as the deterministic
 * tie-breaker.
 *
 * The join pulls the three facts the caption templates and the photo need;
 * the outbox row itself carries only the event and bookkeeping columns.
 *
 * @param database The database to read from.
 * @returns Pending rows in delivery order; empty when nothing is queued.
 */
function selectPendingOutboxRows(database: AppDatabase): PendingOutboxRow[] {
  return database
    .select({
      id: outbox.id,
      event: outbox.event,
      photoPath: receipts.photoPath,
      projectName: projects.name,
      mediaTypeName: mediaTypes.name,
    })
    .from(outbox)
    .innerJoin(receipts, eq(outbox.receiptId, receipts.id))
    .innerJoin(projects, eq(receipts.projectId, projects.id))
    .innerJoin(mediaTypes, eq(receipts.mediaTypeId, mediaTypes.id))
    .where(eq(outbox.status, 'pending'))
    .orderBy(asc(outbox.createdAt), asc(outbox.id))
    .all();
}

/**
 * Narrows a raw outbox event string onto the OutboxEvent union.
 *
 * @param value The stored event text.
 * @returns True when the value is one of the three known events.
 */
function isOutboxEvent(value: string): value is OutboxEvent {
  return OUTBOX_EVENT_VALUES.includes(value);
}

/**
 * Guarantees a caption fits the Bot API limit (issue #18, decision #9).
 *
 * Event strings are short by construction, so this is a safety net; it
 * truncates by code point so a multi-byte character is never split in half.
 *
 * @param caption The caption line built for the event.
 * @returns The caption, at most MAX_TELEGRAM_CAPTION_LENGTH code points.
 */
function clampCaptionToTelegramLimit(caption: string): string {
  if (caption.length <= MAX_TELEGRAM_CAPTION_LENGTH) {
    return caption;
  }
  return Array.from(caption).slice(0, MAX_TELEGRAM_CAPTION_LENGTH).join('');
}

/**
 * Creates the outbox sender worker from injected dependencies.
 *
 * Constructing the worker performs no I/O and starts no timers; the caller
 * drives it by calling runCycle (the production entry point loops over it,
 * tests call it directly), which keeps tests free of real timers.
 *
 * @param dependencies Database, Telegram client, photo root, clock, logger.
 * @returns An OutboxSender whose runCycle drains the pending rows.
 */
export function createOutboxSender(dependencies: OutboxSenderDependencies): OutboxSender {
  const { database, telegramClient, photoStorageDirectory, clock, logger } = dependencies;

  return {
    async runCycle(): Promise<OutboxCycleSummary> {
      const pendingRows = selectPendingOutboxRows(database);
      let sentCount = 0;
      let failedCount = 0;

      for (const row of pendingRows) {
        // One try/catch per row: a single bad row (unknown event, a photo
        // file Telegram cannot read, a network error) must not stop the rest
        // of the drain, and the row stays pending so a later cycle retries
        // it. This is what keeps the queue moving instead of deadlocking on
        // the first poison row (issue #36).
        try {
          if (!isOutboxEvent(row.event)) {
            throw new Error(`Outbox row ${row.id} carries an unknown event "${row.event}"`);
          }

          const fullCaption = buildOutboxEventCaption(row.event, {
            projectName: row.projectName,
            mediaTypeName: row.mediaTypeName,
          });
          const caption = clampCaptionToTelegramLimit(fullCaption);
          if (caption !== fullCaption) {
            logger.warn(
              { outboxId: row.id, event: row.event, fullCaptionLength: fullCaption.length },
              'Outbox caption exceeded the Bot API limit and was truncated',
            );
          }

          // Photo present: upload it from its absolute local path (decision
          // #9). Photo absent («свои носители» may have none): the one
          // message per event still travels, as a caption-only text message.
          const sentMessage =
            row.photoPath === null
              ? await telegramClient.sendTextMessage(caption)
              : await telegramClient.sendPhotoMessage({
                  photoPath: path.resolve(photoStorageDirectory, row.photoPath),
                  caption,
                });

          // Bookkeeping right after each successful send, so a crash
          // mid-drain never re-sends a row already delivered. Old messages
          // are never edited — this only ever writes the outbox row.
          database
            .update(outbox)
            .set({
              status: 'sent',
              telegramMessageId: sentMessage.messageId,
              sentAt: clock.now().toISOString(),
            })
            .where(eq(outbox.id, row.id))
            .run();

          sentCount += 1;
          logger.info(
            {
              outboxId: row.id,
              event: row.event,
              telegramMessageId: sentMessage.messageId,
              hadPhoto: row.photoPath !== null,
            },
            'Outbox notification sent',
          );
        } catch (error) {
          failedCount += 1;
          // Issue #36: a send failure must not lose the row. It stays
          // pending and is logged; the attempts counter, the 429 retry_after
          // wait, and the failed status after ten attempts are issue #37.
          logger.error(
            { err: error, outboxId: row.id, event: row.event },
            'Outbox send failed; the row stays pending for a later cycle',
          );
        }
      }

      return { examinedCount: pendingRows.length, sentCount, failedCount };
    },
  };
}