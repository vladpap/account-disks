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
 * Scope of issue #36: deliver, mark `sent`, and on any send failure leave
 * the row `pending` and log it. Issue #37 adds the limits and retries on
 * top of that delivery loop: pacing gaps between sends (./send-pacing.ts),
 * the `retry_after` wait-and-retry after a Telegram 429, the attempts
 * counter that grows on every send, and the `failed` status with a message
 * to the accounting group after MAX_SEND_ATTEMPTS attempts.
 */
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { AppDatabase } from '../db/client.js';
import { mediaTypes, outbox, projects, receipts, type OutboxEvent } from '../db/schema.js';
import { TelegramRateLimitedError, type SentTelegramMessage, type TelegramClient } from './client.js';
import type { Clock } from './clock.js';
import { buildOutboxEventCaption, buildOutboxFailureNotice } from './outbox-caption.js';
import { createSendPacer } from './send-pacing.js';
import type { SenderWait } from './sender-wait.js';

/**
 * The Bot API caption length limit (issue #18, decision #9). Event strings
 * are short by construction, but the sender owns the guard so an oversized
 * caption can never be handed to Telegram.
 */
const MAX_TELEGRAM_CAPTION_LENGTH = 1024;

/**
 * Send attempts after which a notification is finalized as `failed`
 * (issue #37, spec: «после 10 попыток — статус failed»; a named constant
 * per the spec's Further Notes, so the threshold can be tuned without a
 * redesign). A row that reaches this count without a successful send stops
 * being retried and is reported to the accounting group instead.
 */
export const MAX_SEND_ATTEMPTS = 10;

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
  /** Source of "now" for the sent_at timestamp and the pacing gaps (issue #33/#37). */
  clock: Clock;
  /** Structured JSON logger for send results and failures (decision #16). */
  logger: FastifyBaseLogger;
  /**
   * Pause seam for the pacing gaps and the 429 `retry_after` wait
   * (issue #37). Production injects systemSenderWait; tests inject a wait
   * that records the pauses and advances the injected clock, so the
   * limits and retries are testable without real time.
   */
  senderWait: SenderWait;
}

/** What one drain cycle accomplished; for production observability. */
export interface OutboxCycleSummary {
  /** Pending rows the cycle examined, in created_at order. */
  examinedCount: number;
  /** Rows delivered and marked `sent`. */
  sentCount: number;
  /**
   * Rows that ended the cycle undelivered: left `pending` for a later
   * cycle, or finalized as `failed` after MAX_SEND_ATTEMPTS attempts
   * (issues #36/#37).
   */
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
  /**
   * The instant of the sender's most recent activity (ticket #59): the
   * marker is stamped from the injected clock when the sender is created
   * and refreshed on every runCycle, so the production worker's per-tick
   * loop keeps it fresh regardless of outbox content. The /healthz route
   * reads it to decide whether the sender is alive; the marker is never
   * null, and a sender whose loop died stops refreshing it.
   */
  getLastActivityAt(): Date;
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
  /**
   * Attempts already recorded for this row (issue #37). The retry loop
   * continues from this value, so the counter survives restarts and later
   * cycles pick up where the previous one stopped.
   */
  attempts: number;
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
      attempts: outbox.attempts,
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
 * @param dependencies Database, Telegram client, photo root, clock,
 *   logger, and the pause seam for pacing and retry waits (issue #37).
 * @returns An OutboxSender whose runCycle drains the pending rows.
 */
export function createOutboxSender(dependencies: OutboxSenderDependencies): OutboxSender {
  const { database, telegramClient, photoStorageDirectory, clock, logger, senderWait } =
    dependencies;

  // Pacing history for this sender instance (issue #37): it persists
  // across drain cycles, so the group limits hold across cycles too; a
  // restart starts with an empty history (see send-pacing.ts).
  const sendPacer = createSendPacer();

  // Liveness marker for the /healthz contract (ticket #59): stamped at
  // construction and refreshed on every drain cycle. Stamping at
  // construction — instead of leaving "never ran yet" as null — makes a
  // worker that never started report silence once the silence limit
  // elapses after construction, which is exactly the failure /healthz
  // must surface, while the brief startup window before the first cycle
  // still reads alive.
  let lastActivityAt = clock.now();

  /**
   * Persists the attempts counter after a FAILED send attempt (issue #37).
   * The counter is delivery state, so it is written to the database right
   * away — a crash mid-retry-loop then resumes from the stored count
   * instead of restarting the count from zero. A successful send does NOT
   * call this: its attempts count travels with the `sent` bookkeeping
   * written after delivery.
   *
   * @param outboxId The outbox row to update.
   * @param attempts The attempts count after this attempt.
   */
  const persistSendAttempts = (outboxId: number, attempts: number): void => {
    database.update(outbox).set({ attempts }).where(eq(outbox.id, outboxId)).run();
  };

  /**
   * Runs the pacing gate before one send (issue #37, decision #9): waits
   * out the gap the limits require, then records the attempt instant. The
   * gate runs before EVERY attempt — event messages, 429 retries, and the
   * accounting-group notice alike — so no path around the limits exists.
   */
  const waitForPacingGate = async (): Promise<void> => {
    const pacingWaitMs = sendPacer.waitMillisecondsBeforeNextSend(clock.now());
    if (pacingWaitMs > 0) {
      await senderWait.pause(pacingWaitMs);
    }
    sendPacer.recordSendAttempt(clock.now());
  };

  /**
   * Sends the final-non-delivery notice to the accounting group
   * (issue #37, product-owner decision 17.12.2026). The notice travels to
   * the same group chat as the events, so it passes the same pacing gate
   * and counts against the same limits.
   *
   * The notice is best-effort — the accepted limitation recorded in the
   * spec review (user story 21 caveat): it is sent exactly once through
   * the paced path and is NEVER retried when the send fails; a failed
   * notice is only logged, because retrying would spin the drain on a dead
   * notification. Nothing is lost either way: the event row is already
   * `failed` and stays visible in the outbox data, so the final state can
   * be seen even when the notice never arrived.
   *
   * @param row The finalized outbox row.
   * @param event The row's event, already narrowed to OutboxEvent.
   * @param attempts The attempt count the row exhausted.
   */
  const notifyAccountingGroupOfFinalFailure = async (
    row: PendingOutboxRow,
    event: OutboxEvent,
    attempts: number,
  ): Promise<void> => {
    const notice = buildOutboxFailureNotice(event, {
      projectName: row.projectName,
      outboxId: row.id,
      attempts,
    });
    await waitForPacingGate();
    try {
      await telegramClient.sendTextMessage(notice);
      logger.info(
        { outboxId: row.id, event },
        'Final non-delivery notice sent to the accounting group',
      );
    } catch (error) {
      logger.error(
        { err: error, outboxId: row.id, event },
        'Final non-delivery notice failed; the event row is already failed',
      );
    }
  };

  /**
   * Delivers one pending row with attempts accounting and 429 retries
   * (issue #37): every send attempt increments the counter, a 429 answer
   * waits `retry_after` through the injected wait seam and retries within
   * this cycle, and any other failure leaves the row for a later cycle
   * exactly as issue #36 built it. At the MAX_SEND_ATTEMPTS bound the row
   * becomes `failed` and the accounting group is notified.
   *
   * @param row The pending row to deliver.
   * @param event The row's event, already narrowed to OutboxEvent.
   * @param caption The clamped caption line for the row's event.
   * @returns True when the message was delivered and marked `sent`.
   */
  const deliverRowWithRetries = async (
    row: PendingOutboxRow,
    event: OutboxEvent,
    caption: string,
  ): Promise<boolean> => {
    let attemptsUsed = row.attempts;
    let sentMessage: SentTelegramMessage | null = null;
    let lastError: unknown = null;

    // The bound is MAX_SEND_ATTEMPTS: a notification that never delivers
    // must not spin forever (issue #18 user story 18). A 429 that keeps
    // coming therefore also ends at the same bound.
    while (attemptsUsed < MAX_SEND_ATTEMPTS) {
      attemptsUsed += 1;

      // Pacing gate (issue #37, decision #9) before EVERY attempt — 429
      // retries included — so no path around the limits exists.
      await waitForPacingGate();

      try {
        // Photo present: upload it from its absolute local path (decision
        // #9). Photo absent («свои носители» may have none): the one
        // message per event still travels, as a caption-only text message.
        sentMessage =
          row.photoPath === null
            ? await telegramClient.sendTextMessage(caption)
            : await telegramClient.sendPhotoMessage({
                photoPath: path.resolve(photoStorageDirectory, row.photoPath),
                caption,
              });
        break;
      } catch (error) {
        lastError = error;
        persistSendAttempts(row.id, attemptsUsed);
        if (error instanceof TelegramRateLimitedError && attemptsUsed < MAX_SEND_ATTEMPTS) {
          // Issue #37: a temporary limit must not lose the notification —
          // wait the Bot API's retry_after and retry the same send. The
          // wait goes through the injected seam, so tests control it.
          const retryWaitMs = error.retryAfterSeconds * 1000;
          if (retryWaitMs > 0) {
            await senderWait.pause(retryWaitMs);
          }
          continue;
        }
        // Any other failure (network, photo unreadable, ...) keeps the
        // issue #36 semantics: the row stays pending, is logged below,
        // and a later cycle retries it.
        break;
      }
    }

    if (sentMessage !== null) {
      // Bookkeeping right after each successful send, so a crash
      // mid-drain never re-sends a row already delivered. Old messages
      // are never edited — this only ever writes the outbox row. The
      // attempts count travels with it so the admin interface sees how
      // many sends the delivery took (issue #37).
      database
        .update(outbox)
        .set({
          status: 'sent',
          telegramMessageId: sentMessage.messageId,
          sentAt: clock.now().toISOString(),
          attempts: attemptsUsed,
        })
        .where(eq(outbox.id, row.id))
        .run();
      logger.info(
        {
          outboxId: row.id,
          event,
          telegramMessageId: sentMessage.messageId,
          hadPhoto: row.photoPath !== null,
          attempts: attemptsUsed,
        },
        'Outbox notification sent',
      );
      return true;
    }

    // Undelivered: the attempts were persisted per attempt above.
    if (attemptsUsed >= MAX_SEND_ATTEMPTS) {
      // Issue #37: the attempt bound is reached — finalize the row as
      // `failed` (status and attempts stay visible in the outbox data for
      // the admin interface) and report the final non-delivery to the
      // accounting group (product-owner decision 17.12.2026).
      database.update(outbox).set({ status: 'failed' }).where(eq(outbox.id, row.id)).run();
      logger.error(
        { outboxId: row.id, event, attempts: attemptsUsed },
        'Outbox notification finalized as failed after the attempt bound',
      );
      await notifyAccountingGroupOfFinalFailure(row, event, attemptsUsed);
      return false;
    }

    // Below the bound the row keeps the issue #36 semantics: it stays
    // pending and is logged; a later cycle retries it.
    logger.error(
      { err: lastError, outboxId: row.id, event, attempts: attemptsUsed },
      'Outbox send failed; the row stays pending for a later cycle',
    );
    return false;
  };

  return {
    async runCycle(): Promise<OutboxCycleSummary> {
      // Every executed cycle is the liveness signal (ticket #59): the
      // production loop calls runCycle about every second regardless of
      // outbox content, so refreshing the marker HERE — before the select
      // — proves the loop is ticking even when a cycle then fails on a
      // database problem (the /healthz database check covers that case).
      lastActivityAt = clock.now();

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
          const event = row.event;
          if (!isOutboxEvent(event)) {
            throw new Error(`Outbox row ${row.id} carries an unknown event "${event}"`);
          }

          const fullCaption = buildOutboxEventCaption(event, {
            projectName: row.projectName,
            mediaTypeName: row.mediaTypeName,
          });
          const caption = clampCaptionToTelegramLimit(fullCaption);
          if (caption !== fullCaption) {
            logger.warn(
              { outboxId: row.id, event, fullCaptionLength: fullCaption.length },
              'Outbox caption exceeded the Bot API limit and was truncated',
            );
          }

          const delivered = await deliverRowWithRetries(row, event, caption);
          if (delivered) {
            sentCount += 1;
          } else {
            failedCount += 1;
          }
        } catch (error) {
          // Issue #36: a row-level failure must not lose the row. It stays
          // pending and is logged; the attempts accounting and the 429
          // retry live inside deliverRowWithRetries (issue #37).
          failedCount += 1;
          logger.error(
            { err: error, outboxId: row.id, event: row.event },
            'Outbox send failed; the row stays pending for a later cycle',
          );
        }
      }

      return { examinedCount: pendingRows.length, sentCount, failedCount };
    },
    getLastActivityAt(): Date {
      return lastActivityAt;
    },
  };
}