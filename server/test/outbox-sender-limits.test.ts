/**
 * Integration tests for the outbox sender's limits and retries (issue #37).
 *
 * The sender must respect the Telegram API limits (issue #18, decision #9:
 * at most 1 message per second per chat and at most 20 per minute per
 * group), must wait `retry_after` and retry after a 429 so a temporary
 * limit never loses a notification, must count every send attempt, and
 * must finalize a notification as `failed` after ten attempts with a
 * message to the accounting group (product-owner decision 17.12.2026).
 *
 * The agreed seam (issue #18, Testing Decisions: "the application with a
 * substituted Telegram client and injected clocks") plus the wait seam of
 * issue #37: every test here injects a controllable clock and a recording
 * wait, so pacing and retry behaviour is deterministic and no test uses
 * real Telegram or real time.
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../src/db/client.js';
import {
  mediaTypes,
  outbox,
  receipts,
  type OutboxEvent,
  type ReceiptKind,
} from '../src/db/schema.js';
import { TelegramRateLimitedError } from '../src/telegram/client.js';
import {
  FIXTURE_TIMESTAMP,
  seededDiskTypeId,
  seedFixtureUser,
  seedProject,
} from './support/fixtures.js';
import { createControllableClock, createRecordingSenderWait } from './support/sender-time.js';
import { withHarness } from './support/harness.js';

/** The fake time all tests start from; the recording wait moves it. */
const BASE_INSTANT = new Date('2026-12-17T12:00:00.000Z');

/** Name of the fixture project the sender tests hang their rows off. */
const SENDER_TEST_PROJECT_NAME = 'Fixture Project';

/**
 * Looks up a seeded media type by name.
 *
 * @param database The database to query.
 * @param name The media type name from the seed migration.
 * @returns The media type id.
 * @throws If the seed migration did not create the type.
 */
function mediaTypeIdByName(database: AppDatabase, name: string): number {
  const row = database
    .select({ id: mediaTypes.id })
    .from(mediaTypes)
    .where(eq(mediaTypes.name, name))
    .get();
  if (row === undefined) {
    throw new Error(`Media type "${name}" is missing; the seed migration did not run`);
  }
  return row.id;
}

/**
 * Seeds the reference rows the sender's joins need (one user, one project,
 * the «диск» media type) and returns their ids.
 *
 * @param database The harness database to seed.
 * @returns Project id plus the «диск» media type id.
 */
function seedSenderReferences(database: AppDatabase): { projectId: number; diskTypeId: number } {
  seedFixtureUser(database);
  return {
    projectId: seedProject(database, SENDER_TEST_PROJECT_NAME),
    diskTypeId: seededDiskTypeId(database),
  };
}

/**
 * Inserts one receipt plus its `pending` outbox row and returns both ids.
 *
 * The receipt carries only what the sender's joins read (project, media
 * type, photo path); author and handover columns stay null because the
 * sender never looks at them.
 *
 * @param database The harness database to insert into.
 * @param options Event, references, optional photo path, and creation time.
 * @returns The new receipt id and outbox id.
 */
function insertPendingOutboxRow(
  database: AppDatabase,
  options: {
    event: OutboxEvent;
    projectId: number;
    mediaTypeId: number;
    photoPath?: string | null;
    createdAt?: string;
  },
): { receiptId: number; outboxId: number } {
  const kind: ReceiptKind =
    options.event === 'own_media_handed_over' ? 'own_media' : 'intake';
  const createdAt = options.createdAt ?? FIXTURE_TIMESTAMP;
  const receiptRow = database
    .insert(receipts)
    .values({
      kind,
      mediaTypeId: options.mediaTypeId,
      quantity: 1,
      projectId: options.projectId,
      photoPath: options.photoPath ?? null,
      createdAt,
    })
    .returning({ id: receipts.id })
    .get()!;
  const outboxRow = database
    .insert(outbox)
    .values({
      event: options.event,
      receiptId: receiptRow.id,
      status: 'pending',
      attempts: 0,
      telegramMessageId: null,
      createdAt,
      sentAt: null,
    })
    .returning({ id: outbox.id })
    .get()!;
  return { receiptId: receiptRow.id, outboxId: outboxRow.id };
}

/**
 * Reads one outbox row by id.
 *
 * @param database The harness database to query.
 * @param outboxId The row id.
 * @returns The stored outbox row.
 */
function readOutboxRow(database: AppDatabase, outboxId: number) {
  const row = database.select().from(outbox).where(eq(outbox.id, outboxId)).get();
  if (row === undefined) {
    throw new Error(`Outbox row ${outboxId} vanished`);
  }
  return row;
}

describe('outbox sender pacing (issue #37)', () => {
  it('paces consecutive sends to the same chat at least one second apart', async () => {
    const clock = createControllableClock(BASE_INSTANT);
    const senderWait = createRecordingSenderWait(clock);
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        // Three events queue for the same drain. Without pacing all three
        // would be sent at the same instant, violating the ≤1 message per
        // second per chat limit (issue #18, decision #9).
        for (const photoFile of ['one.jpg', 'two.jpg', 'three.jpg']) {
          insertPendingOutboxRow(harness.database, {
            event: 'intake',
            projectId: references.projectId,
            mediaTypeId: references.diskTypeId,
            photoPath: `photos/2026-12/${photoFile}`,
          });
        }

        const summary = await harness.app.outboxSender.runCycle();

        expect(summary.sentCount).toBe(3);
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(3);
        // The sender waits exactly one second before the second and the
        // third send; the first send needs no wait (nothing sent before).
        expect(senderWait.requestedPauseMilliseconds).toEqual([1000, 1000]);
        // Delivery order is preserved despite the pacing gaps: the fake
        // client records absolute photo paths (photo root + relative path).
        expect(
          harness.telegramClient.sentPhotoMessages.map((message) => message.photoPath),
        ).toEqual([
          path.join(harness.photoDirectory, 'photos/2026-12/one.jpg'),
          path.join(harness.photoDirectory, 'photos/2026-12/two.jpg'),
          path.join(harness.photoDirectory, 'photos/2026-12/three.jpg'),
        ]);
        // Fake time advanced by exactly the two one-second gaps.
        expect(clock.now().getTime() - BASE_INSTANT.getTime()).toBe(2000);
        // Every queued row reached `sent` — pacing slows the drain down,
        // it does not drop or postpone rows.
        const allRows = harness.database.select().from(outbox).all();
        expect(allRows).toHaveLength(3);
        expect(allRows.every((row) => row.status === 'sent')).toBe(true);
      },
      { clock, senderWait },
    );
  });
});

describe('outbox sender per-minute group pacing (issue #37)', () => {
  /**
   * Inserts n pending intake rows (photo paths the fake client only
   * records; no files on disk are needed).
   *
   * @param database The harness database to insert into.
   * @param projectId The project the receipts belong to.
   * @param mediaTypeId The media type of the receipts.
   * @param count How many rows to queue.
   */
  function queueIntakeRows(
    database: AppDatabase,
    projectId: number,
    mediaTypeId: number,
    count: number,
  ): void {
    for (let index = 1; index <= count; index += 1) {
      insertPendingOutboxRow(database, {
        event: 'intake',
        projectId,
        mediaTypeId,
        photoPath: `photos/2026-12/batch-${index}.jpg`,
      });
    }
  }

  it('keeps a burst of 21 sends within 20 per minute for the group', async () => {
    const clock = createControllableClock(BASE_INSTANT);
    const senderWait = createRecordingSenderWait(clock);
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        // 21 events queue for one drain. Without pacing all 21 would be
        // sent at the same instant, far past the ≤20 per minute per group
        // limit (issue #18, decision #9).
        queueIntakeRows(harness.database, references.projectId, references.diskTypeId, 21);

        const summary = await harness.app.outboxSender.runCycle();

        expect(summary.sentCount).toBe(21);
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(21);
        // The first 20 sends are paced one second apart (the per-second
        // limit); the 21st must wait until a full minute has passed since
        // the FIRST send: 20 sends occupy [0, 19000], so the 21st waits
        // 60000 - 19000 = 41000 ms and lands exactly one minute after the
        // first send.
        expect(senderWait.requestedPauseMilliseconds).toEqual([
          ...Array(19).fill(1000),
          41000,
        ]);
        expect(clock.now().getTime() - BASE_INSTANT.getTime()).toBe(60000);
        // Pacing slows the drain down; it does not drop or postpone rows.
        const allRows = harness.database.select().from(outbox).all();
        expect(allRows).toHaveLength(21);
        expect(allRows.every((row) => row.status === 'sent')).toBe(true);
      },
      { clock, senderWait },
    );
  });

  it('keeps the per-minute limit across drain cycles, not just within one', async () => {
    const clock = createControllableClock(BASE_INSTANT);
    const senderWait = createRecordingSenderWait(clock);
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        // A burst of 20 events queues first; cycle 1 drains all of them
        // (the per-second limit spaces them one second apart).
        queueIntakeRows(harness.database, references.projectId, references.diskTypeId, 20);

        const firstCycle = await harness.app.outboxSender.runCycle();
        expect(firstCycle.sentCount).toBe(20);
        expect(senderWait.requestedPauseMilliseconds).toEqual(Array(19).fill(1000));

        // A 21st event arrives after the burst; cycle 2 finds it pending.
        // The pacing history survives the cycle boundary: the 21st send
        // still waits out the minute opened by the first send (41000 ms,
        // landing exactly one minute after it).
        insertPendingOutboxRow(harness.database, {
          event: 'intake',
          projectId: references.projectId,
          mediaTypeId: references.diskTypeId,
          photoPath: 'photos/2026-12/batch-21.jpg',
        });
        const secondCycle = await harness.app.outboxSender.runCycle();
        expect(secondCycle.sentCount).toBe(1);
        expect(senderWait.requestedPauseMilliseconds).toEqual([...Array(19).fill(1000), 41000]);
        expect(clock.now().getTime() - BASE_INSTANT.getTime()).toBe(60000);
        const allRows = harness.database.select().from(outbox).all();
        expect(allRows).toHaveLength(21);
        expect(allRows.every((row) => row.status === 'sent')).toBe(true);
      },
      { clock, senderWait },
    );
  });
});

describe('outbox sender attempts accounting (issue #37)', () => {
  it('records one attempt for a delivery that succeeds on the first try', async () => {
    const clock = createControllableClock(BASE_INSTANT);
    const senderWait = createRecordingSenderWait(clock);
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        const { outboxId } = insertPendingOutboxRow(harness.database, {
          event: 'intake',
          projectId: references.projectId,
          mediaTypeId: references.diskTypeId,
          photoPath: 'photos/2026-12/first-try.jpg',
        });

        await harness.app.outboxSender.runCycle();

        // The counter grows on EVERY send, successful ones included: the
        // status and the attempts count are the delivery facts the admin
        // interface reads from the outbox data (issue #37).
        const sentRow = readOutboxRow(harness.database, outboxId);
        expect(sentRow.status).toBe('sent');
        expect(sentRow.attempts).toBe(1);
        // A first-try delivery needs no pacing wait and no retry wait.
        expect(senderWait.requestedPauseMilliseconds).toEqual([]);
      },
      { clock, senderWait },
    );
  });
});

describe('outbox sender failed finalization (issue #37)', () => {
  it('finalizes a row as failed after 10 non-rate-limit failures and messages the accounting group', async () => {
    const clock = createControllableClock(BASE_INSTANT);
    const senderWait = createRecordingSenderWait(clock);
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        const { outboxId } = insertPendingOutboxRow(harness.database, {
          event: 'intake',
          projectId: references.projectId,
          mediaTypeId: references.diskTypeId,
          photoPath: 'photos/2026-12/never-delivered.jpg',
        });

        // The next ten sends all fail with a plain (non-429) error — one
        // attempt per cycle, exactly as issue #36 built the retry path.
        // The notice itself is the eleventh send and must still succeed.
        harness.telegramClient.failNextSends(10, new Error('network down'));

        // Cycles 1–9: the attempt grows, the row stays pending, and the
        // cycle reports the row as not delivered.
        for (let cycleNumber = 1; cycleNumber <= 9; cycleNumber += 1) {
          const summary = await harness.app.outboxSender.runCycle();
          expect(summary.failedCount).toBe(1);
          expect(summary.sentCount).toBe(0);
          const row = readOutboxRow(harness.database, outboxId);
          expect(row.status).toBe('pending');
          expect(row.attempts).toBe(cycleNumber);
        }

        // Cycle 10: the bound is reached — the row becomes `failed`, the
        // attempts and status are visible in the outbox data (the admin
        // interface reads them from here), and the accounting group
        // receives the final-non-delivery message.
        const finalSummary = await harness.app.outboxSender.runCycle();
        expect(finalSummary.failedCount).toBe(1);
        expect(finalSummary.sentCount).toBe(0);
        const failedRow = readOutboxRow(harness.database, outboxId);
        expect(failedRow.status).toBe('failed');
        expect(failedRow.attempts).toBe(10);
        expect(failedRow.telegramMessageId).toBeNull();
        expect(failedRow.sentAt).toBeNull();

        // The notice went to the group chat as a text message naming the
        // event (glossary: «поступление»), the project, the row, and the
        // attempt count. No event message was ever delivered.
        expect(harness.telegramClient.sentPhotoMessages).toEqual([]);
        expect(harness.telegramClient.sentTextMessages).toHaveLength(1);
        const notice = harness.telegramClient.sentTextMessages[0]!;
        expect(notice).toContain('Уведомление окончательно не доставлено');
        expect(notice).toContain('поступление');
        expect(notice).toContain('Fixture Project');
        expect(notice).toContain('попыток: 10');
      },
      { clock, senderWait },
    );
  });

  it('finalizes a row as failed after 10 consecutive 429 answers within one cycle', async () => {
    const clock = createControllableClock(BASE_INSTANT);
    const senderWait = createRecordingSenderWait(clock);
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        const { outboxId } = insertPendingOutboxRow(harness.database, {
          event: 'intake',
          projectId: references.projectId,
          mediaTypeId: references.diskTypeId,
          photoPath: 'photos/2026-12/always-limited.jpg',
        });

        // Every send answers 429 with retry_after = 2 s; the sender waits
        // and retries within this cycle until the attempt bound.
        harness.telegramClient.failNextSends(10, new TelegramRateLimitedError(2));

        const summary = await harness.app.outboxSender.runCycle();

        expect(summary.failedCount).toBe(1);
        expect(summary.sentCount).toBe(0);
        const failedRow = readOutboxRow(harness.database, outboxId);
        expect(failedRow.status).toBe('failed');
        expect(failedRow.attempts).toBe(10);

        // Nine retry_after waits (after attempts 1–9; the 10th attempt ends
        // the row instead of retrying) plus the one-second pacing gap in
        // front of the accounting-group notice.
        expect(senderWait.requestedPauseMilliseconds).toEqual([
          ...Array(9).fill(2000),
          1000,
        ]);
        // No event message was ever delivered; the notice went out as text.
        expect(harness.telegramClient.sentPhotoMessages).toEqual([]);
        expect(harness.telegramClient.sentTextMessages).toHaveLength(1);
        expect(harness.telegramClient.sentTextMessages[0]).toContain(
          'Уведомление окончательно не доставлено',
        );
      },
      { clock, senderWait },
    );
  });
});

describe('outbox sender 429 retries (issue #37)', () => {
  it('waits retry_after after a 429 and retries the same send', async () => {
    const clock = createControllableClock(BASE_INSTANT);
    const senderWait = createRecordingSenderWait(clock);
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        const { outboxId } = insertPendingOutboxRow(harness.database, {
          event: 'intake',
          projectId: references.projectId,
          mediaTypeId: references.diskTypeId,
          photoPath: 'photos/2026-12/rate-limited.jpg',
        });

        // Telegram answers the first send with 429 and retry_after = 3 s.
        harness.telegramClient.failNextSend(new TelegramRateLimitedError(3));

        const summary = await harness.app.outboxSender.runCycle();

        // The retry went through: exactly one message was delivered ...
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(1);
        expect(summary.sentCount).toBe(1);
        // ... after waiting the Bot API's retry_after (the only wait the
        // cycle requested — no pacing gaps at this slice's single send).
        expect(senderWait.requestedPauseMilliseconds).toEqual([3000]);
        // The row records BOTH attempts (the 429'd send and the successful
        // retry — the counter grows on every send) and the sent_at after
        // the wait.
        const sentRow = readOutboxRow(harness.database, outboxId);
        expect(sentRow.status).toBe('sent');
        expect(sentRow.attempts).toBe(2);
        expect(sentRow.sentAt).toBe(
          new Date(BASE_INSTANT.getTime() + 3000).toISOString(),
        );
      },
      { clock, senderWait },
    );
  });
});