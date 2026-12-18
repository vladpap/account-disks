/**
 * Integration tests for the outbox sender worker (issue #36).
 *
 * The sender is the second half of the outbox promise (issue #18,
 * decision #9): receipt actions create `pending` outbox rows in the same
 * transaction, and this worker drains them into the group chat as exactly
 * one message per event — photo by absolute local path plus one caption
 * line — then marks the row `sent`. Delivery is guaranteed by the database
 * state, not process memory, so these tests drive the worker over real
 * rows and a substituted Telegram client (the agreed seam: "the application
 * with a substituted Telegram client and injected clocks"; decision #15).
 *
 * The end-to-end HTTP path (action → notification) is ticket #38; here the
 * rows are seeded directly so each test pins one sender behaviour.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { openDatabase } from '../src/db/client.js';
import type { AppDatabase } from '../src/db/client.js';
import { outbox, receipts } from '../src/db/schema.js';
import { savePhotoFile } from '../src/domain/photos.js';
import type { Clock } from '../src/telegram/clock.js';
import { createOutboxSender, startOutboxSenderWorker, type OutboxSender } from '../src/telegram/outbox-sender.js';
import { createAppLogger } from '../src/logging/logger.js';
import { CollectingStream } from './support/collecting-stream.js';
import {
  FIXTURE_PROJECT_NAME,
  MINIMAL_JPEG_BYTES,
  buildIntakeForm,
  seededDiskTypeId,
  seedFixtureUser,
  seedProject,
} from './support/fixtures.js';
import { FIRST_FAKE_MESSAGE_ID, createFakeTelegramClient } from './support/fake-telegram-client.js';
import { withHarness } from './support/harness.js';
import { insertPendingOutboxRow, mediaTypeIdByName, readOutboxRow } from './support/outbox-fixtures.js';
import { createImmediateSenderWait } from './support/sender-time.js';

/** A fixed instant so sent_at never depends on real time (issue #33). */
const FIXED_CLOCK_INSTANT = new Date('2026-12-17T12:00:00.000Z');
const FIXED_CLOCK: Clock = { now: () => FIXED_CLOCK_INSTANT };
const FIXED_CLOCK_ISO = FIXED_CLOCK_INSTANT.toISOString();

/**
 * Seeds the reference rows the sender's joins need (one user, one project,
 * two media types) and returns their ids. Call once per test database.
 *
 * @param database The harness database to seed.
 * @returns Project id plus the «диск» and «DVD» media type ids.
 */
function seedSenderReferences(database: AppDatabase): {
  projectId: number;
  diskTypeId: number;
  dvdTypeId: number;
} {
  seedFixtureUser(database);
  const projectId = seedProject(database, FIXTURE_PROJECT_NAME);
  return {
    projectId,
    diskTypeId: seededDiskTypeId(database),
    dvdTypeId: mediaTypeIdByName(database, 'DVD'),
  };
}

/**
 * Creates a logger writing JSON lines into a collecting stream, so tests
 * can assert the sender logged a send failure (issue #36).
 *
 * @returns The logger to inject and the stream that collects its output.
 */
function createCapturingLogger(): { logger: ReturnType<typeof createAppLogger>; stream: CollectingStream } {
  const stream = new CollectingStream();
  const logger = createAppLogger({ destination: stream, level: 'info' });
  return { logger, stream };
}

describe('outbox sender (issue #36)', () => {
  it('delivers a pending intake row as exactly one photo message and marks it sent', async () => {
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        const form = buildIntakeForm({
          projectId: references.projectId,
          mediaTypeId: references.diskTypeId,
          quantity: 3,
        });
        const response = await harness.app.inject({
          method: 'POST',
          url: '/api/receipts',
          payload: form,
        });
        expect(response.statusCode).toBe(201);
        const receiptId = (response.json() as { id: number }).id;
        const receipt = harness.database
          .select()
          .from(receipts)
          .where(eq(receipts.id, receiptId))
          .get()!;

        await harness.app.outboxSender.runCycle();

        // Exactly one message: the photo by absolute local path plus the
        // decision-#5 intake caption, and nothing sent as text.
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(1);
        expect(harness.telegramClient.sentPhotoMessages[0]!.photoPath).toBe(
          path.join(harness.photoDirectory, receipt.photoPath!),
        );
        expect(harness.telegramClient.sentPhotoMessages[0]!.caption).toBe(
          'Поступило · проект „Fixture Project“',
        );
        expect(harness.telegramClient.sentTextMessages).toEqual([]);

        // The row is now sent, carrying the Telegram message id and sent_at.
        const sentRow = harness.database
          .select()
          .from(outbox)
          .where(eq(outbox.receiptId, receiptId))
          .get()!;
        expect(sentRow.status).toBe('sent');
        expect(sentRow.telegramMessageId).toBe(FIRST_FAKE_MESSAGE_ID);
        expect(sentRow.sentAt).toBe(FIXED_CLOCK_ISO);
      },
      { clock: FIXED_CLOCK },
    );
  });

  it('sends a handed-over row as one photo message with the «Отдано» caption', async () => {
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        const { outboxId } = insertPendingOutboxRow(harness.database, {
          event: 'handed_over',
          projectId: references.projectId,
          mediaTypeId: references.diskTypeId,
          photoPath: 'photos/2026-12/handover.jpg',
        });

        await harness.app.outboxSender.runCycle();

        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(1);
        expect(harness.telegramClient.sentPhotoMessages[0]!.caption).toBe(
          'Отдано · диск проект „Fixture Project“',
        );
        expect(readOutboxRow(harness.database, outboxId).status).toBe('sent');
      },
      { clock: FIXED_CLOCK },
    );
  });

  it('sends an own-media row with a photo as one photo message with the «Отданы свои носители» caption', async () => {
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        const { outboxId } = insertPendingOutboxRow(harness.database, {
          event: 'own_media_handed_over',
          projectId: references.projectId,
          mediaTypeId: references.dvdTypeId,
          photoPath: 'photos/2026-12/own.jpg',
        });

        await harness.app.outboxSender.runCycle();

        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(1);
        expect(harness.telegramClient.sentPhotoMessages[0]!.caption).toBe(
          'Отданы свои носители · DVD проект „Fixture Project“',
        );
        expect(harness.telegramClient.sentPhotoMessages[0]!.photoPath).toBe(
          path.join(harness.photoDirectory, 'photos/2026-12/own.jpg'),
        );
        expect(readOutboxRow(harness.database, outboxId).status).toBe('sent');
      },
      { clock: FIXED_CLOCK },
    );
  });

  it('sends a photo-less own-media row as one caption-only text message', async () => {
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        const { outboxId } = insertPendingOutboxRow(harness.database, {
          event: 'own_media_handed_over',
          projectId: references.projectId,
          mediaTypeId: references.dvdTypeId,
          photoPath: null,
        });

        await harness.app.outboxSender.runCycle();

        // No photo on the card, so the one message per event travels as a
        // caption-only text message (issue #36 seam extension).
        expect(harness.telegramClient.sentPhotoMessages).toEqual([]);
        expect(harness.telegramClient.sentTextMessages).toEqual([
          'Отданы свои носители · DVD проект „Fixture Project“',
        ]);
        const sentRow = readOutboxRow(harness.database, outboxId);
        expect(sentRow.status).toBe('sent');
        expect(sentRow.telegramMessageId).toBe(FIRST_FAKE_MESSAGE_ID);
        expect(sentRow.sentAt).toBe(FIXED_CLOCK_ISO);
      },
      { clock: FIXED_CLOCK },
    );
  });

  it('delivers pending rows in created_at order, breaking ties by id', async () => {
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        const earlierInstant = '2026-01-01T00:00:00.000Z';
        const laterInstant = '2026-01-02T00:00:00.000Z';

        // Insertion order deliberately differs from delivery order: the row
        // with the LATEST created_at is inserted FIRST (lowest id). Delivery
        // must follow created_at, not insertion order; the two rows sharing
        // the earlier instant must then be ordered by their ids.
        const insertedFirstLatest = insertPendingOutboxRow(harness.database, {
          event: 'intake',
          projectId: references.projectId,
          mediaTypeId: references.diskTypeId,
          photoPath: 'photos/2026-01/latest.jpg',
          createdAt: laterInstant,
        });
        const insertedSecondEarlier = insertPendingOutboxRow(harness.database, {
          event: 'handed_over',
          projectId: references.projectId,
          mediaTypeId: references.diskTypeId,
          photoPath: 'photos/2026-01/earlier-low-id.jpg',
          createdAt: earlierInstant,
        });
        const insertedThirdEarlier = insertPendingOutboxRow(harness.database, {
          event: 'own_media_handed_over',
          projectId: references.projectId,
          mediaTypeId: references.dvdTypeId,
          photoPath: 'photos/2026-01/earlier-high-id.jpg',
          createdAt: earlierInstant,
        });

        await harness.app.outboxSender.runCycle();

        // All three travel as photo messages, so the single recorded array
        // shows the exact delivery order: the two earlier-instant rows first
        // (by id), then the later one.
        expect(harness.telegramClient.sentPhotoMessages.map((m) => m.photoPath)).toEqual([
          path.join(harness.photoDirectory, 'photos/2026-01/earlier-low-id.jpg'),
          path.join(harness.photoDirectory, 'photos/2026-01/earlier-high-id.jpg'),
          path.join(harness.photoDirectory, 'photos/2026-01/latest.jpg'),
        ]);
        expect(readOutboxRow(harness.database, insertedFirstLatest.outboxId).status).toBe('sent');
        expect(readOutboxRow(harness.database, insertedSecondEarlier.outboxId).status).toBe('sent');
        expect(readOutboxRow(harness.database, insertedThirdEarlier.outboxId).status).toBe('sent');
      },
      { clock: FIXED_CLOCK },
    );
  });

  it('does not re-send a row that is already sent on a second cycle', async () => {
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        const { outboxId } = insertPendingOutboxRow(harness.database, {
          event: 'intake',
          projectId: references.projectId,
          mediaTypeId: references.diskTypeId,
          photoPath: 'photos/2026-12/once.jpg',
        });

        await harness.app.outboxSender.runCycle();
        const afterFirst = readOutboxRow(harness.database, outboxId);
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(1);

        // A second drain finds no pending rows, so nothing is re-sent and
        // the stored message id is untouched (old messages are never edited).
        const secondSummary = await harness.app.outboxSender.runCycle();
        expect(secondSummary.examinedCount).toBe(0);
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(1);
        const afterSecond = readOutboxRow(harness.database, outboxId);
        expect(afterSecond.status).toBe('sent');
        expect(afterSecond.telegramMessageId).toBe(afterFirst.telegramMessageId);
        expect(afterSecond.sentAt).toBe(afterFirst.sentAt);
      },
      { clock: FIXED_CLOCK },
    );
  });

  it('leaves a row pending and logs it when the send fails', async () => {
    const { logger, stream } = createCapturingLogger();
    await withHarness(
      async (harness) => {
        const references = seedSenderReferences(harness.database);
        const { outboxId } = insertPendingOutboxRow(harness.database, {
          event: 'intake',
          projectId: references.projectId,
          mediaTypeId: references.diskTypeId,
          photoPath: 'photos/2026-12/flaky.jpg',
        });

        // The next send throws; the row must survive it (issue #36).
        harness.telegramClient.failNextSend(new Error('network down'));

        const summary = await harness.app.outboxSender.runCycle();

        expect(summary.failedCount).toBe(1);
        expect(summary.sentCount).toBe(0);
        // Nothing was delivered, and the row is still pending for a retry.
        expect(harness.telegramClient.sentPhotoMessages).toEqual([]);
        expect(harness.telegramClient.sentTextMessages).toEqual([]);
        const stillPending = readOutboxRow(harness.database, outboxId);
        expect(stillPending.status).toBe('pending');
        expect(stillPending.telegramMessageId).toBeNull();
        expect(stillPending.sentAt).toBeNull();
        // The failure was logged through the injected logger (decision #16).
        expect(stream.allText()).toContain('Outbox send failed');
      },
      { clock: FIXED_CLOCK, logger },
    );
  });

  it('truncates a caption that would exceed the 1024-character Bot API limit', async () => {
    await withHarness(
      async (harness) => {
        seedFixtureUser(harness.database);
        // Event strings are short by construction, so the only way to push
        // a caption past the limit is an absurdly long project name; the
        // sender still owns the guard (issue #18, decision #9).
        const longProjectName = 'Д'.repeat(1100);
        const projectId = seedProject(harness.database, longProjectName);
        const dvdTypeId = mediaTypeIdByName(harness.database, 'DVD');
        const { outboxId } = insertPendingOutboxRow(harness.database, {
          event: 'own_media_handed_over',
          projectId,
          mediaTypeId: dvdTypeId,
          photoPath: null,
        });

        await harness.app.outboxSender.runCycle();

        expect(harness.telegramClient.sentTextMessages).toHaveLength(1);
        // The delivered caption is clamped to exactly the Bot API limit.
        expect(harness.telegramClient.sentTextMessages[0]!.length).toBe(1024);
        expect(readOutboxRow(harness.database, outboxId).status).toBe('sent');
      },
      { clock: FIXED_CLOCK },
    );
  });

  it('re-sends pending rows after a restart, driven by database state not memory', async () => {
    // Two "processes" share one database file and photo directory; the
    // second opens the file afresh with a brand-new sender and a brand-new
    // fake client, proving the worker reads delivery state from the DB
    // (issue #18, decision #9: guaranteed delivery via the outbox, not
    // process memory).
    const temporaryDirectory = mkdtempSync(path.join(tmpdir(), 'account-disks-restart-'));
    const databasePath = path.join(temporaryDirectory, 'test.db');
    const photoStorageDirectory = path.join(temporaryDirectory, 'photo-storage');
    const silentLogger = createAppLogger({ level: 'silent' });
    let outboxId: number;

    try {
      // Process 1: a pending row whose send fails stays pending.
      {
        const opened = openDatabase(databasePath);
        seedFixtureUser(opened.database);
        const projectId = seedProject(opened.database, FIXTURE_PROJECT_NAME);
        const diskTypeId = seededDiskTypeId(opened.database);
        outboxId = insertPendingOutboxRow(opened.database, {
          event: 'intake',
          projectId,
          mediaTypeId: diskTypeId,
          photoPath: 'photos/2026-12/restart.jpg',
        }).outboxId;
        // The photo lives on disk, so it survives the restart too.
        savePhotoFile(photoStorageDirectory, 'photos/2026-12/restart.jpg', MINIMAL_JPEG_BYTES);

        const firstClient = createFakeTelegramClient();
        firstClient.failNextSend(new Error('process crashed before the send landed'));
        const firstSender = createOutboxSender({
          database: opened.database,
          telegramClient: firstClient,
          photoStorageDirectory,
          clock: FIXED_CLOCK,
          logger: silentLogger,
          senderWait: createImmediateSenderWait(),
        });
        const firstSummary = await firstSender.runCycle();

        expect(firstSummary.failedCount).toBe(1);
        expect(firstClient.sentPhotoMessages).toEqual([]);
        expect(readOutboxRow(opened.database, outboxId).status).toBe('pending');
        opened.close();
      }

      // Process 2 (after restart): the same pending row is re-sent.
      {
        const opened = openDatabase(databasePath);
        const secondClient = createFakeTelegramClient();
        const secondSender = createOutboxSender({
          database: opened.database,
          telegramClient: secondClient,
          photoStorageDirectory,
          clock: FIXED_CLOCK,
          logger: silentLogger,
          senderWait: createImmediateSenderWait(),
        });
        const secondSummary = await secondSender.runCycle();

        expect(secondSummary.sentCount).toBe(1);
        expect(secondClient.sentPhotoMessages).toHaveLength(1);
        expect(secondClient.sentPhotoMessages[0]!.photoPath).toBe(
          path.join(photoStorageDirectory, 'photos/2026-12/restart.jpg'),
        );
        const sentRow = readOutboxRow(opened.database, outboxId);
        expect(sentRow.status).toBe('sent');
        expect(sentRow.telegramMessageId).toBe(FIRST_FAKE_MESSAGE_ID);
        expect(sentRow.sentAt).toBe(FIXED_CLOCK_ISO);
        opened.close();
      }
    } finally {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });
});

describe('outbox sender worker loop (issue #36)', () => {
  /** A sender stub that records how many drain cycles ran. */
  function createCountingSender(onCycle: (callNumber: number) => Promise<void>): {
    sender: OutboxSender;
    cycleCount: () => number;
  } {
    let cycles = 0;
    // The worker loop never reads the liveness marker (ticket #59 reads it
    // through /healthz, which these loop tests do not exercise), so the
    // stub just keeps the interface complete by refreshing it per cycle.
    let lastActivityAt = new Date(0);
    return {
      sender: {
        async runCycle() {
          cycles += 1;
          lastActivityAt = new Date();
          await onCycle(cycles);
          return { examinedCount: 0, sentCount: 0, failedCount: 0 };
        },
        getLastActivityAt() {
          return lastActivityAt;
        },
      },
      cycleCount: () => cycles,
    };
  }

  it('drains once at startup, then on every interval, until stopped', async () => {
    vi.useFakeTimers();
    try {
      const { sender, cycleCount } = createCountingSender(async () => {});
      const silentLogger = createAppLogger({ level: 'silent' });
      const worker = startOutboxSenderWorker(sender, { intervalMs: 1000, logger: silentLogger });

      // The first drain runs immediately so pre-restart pending rows go out
      // without waiting for the first interval (restart safety).
      await vi.advanceTimersByTimeAsync(0);
      expect(cycleCount()).toBe(1);

      // Each interval runs the next drain.
      await vi.advanceTimersByTimeAsync(1000);
      expect(cycleCount()).toBe(2);
      await vi.advanceTimersByTimeAsync(1000);
      expect(cycleCount()).toBe(3);

      // Stopping halts the loop for good.
      await worker.stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(cycleCount()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps draining after a cycle throws, logging the failure', async () => {
    vi.useFakeTimers();
    try {
      const { sender, cycleCount } = createCountingSender(async (callNumber) => {
        if (callNumber === 1) {
          throw new Error('database unavailable');
        }
      });
      const { logger, stream } = createCapturingLogger();
      const worker = startOutboxSenderWorker(sender, { intervalMs: 1000, logger });

      await vi.advanceTimersByTimeAsync(0); // first cycle throws
      await vi.advanceTimersByTimeAsync(1000); // second cycle succeeds

      // The loop survived the failed cycle and kept going.
      expect(cycleCount()).toBe(2);
      expect(stream.allText()).toContain('Outbox drain cycle failed');
      await worker.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});