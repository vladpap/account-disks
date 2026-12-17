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
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../src/db/client.js';
import {
  mediaTypes,
  outbox,
  receipts,
  type OutboxEvent,
  type ReceiptKind,
} from '../src/db/schema.js';
import type { Clock } from '../src/telegram/clock.js';
import { createAppLogger } from '../src/logging/logger.js';
import {
  FIXTURE_TIMESTAMP,
  buildIntakeForm,
  seededDiskTypeId,
  seedFixtureUser,
  seedProject,
} from './support/fixtures.js';
import { withHarness, type TestHarness } from './support/harness.js';

/** A fixed instant so sent_at never depends on real time (issue #33). */
const FIXED_CLOCK_INSTANT = new Date('2026-12-17T12:00:00.000Z');
const FIXED_CLOCK: Clock = { now: () => FIXED_CLOCK_INSTANT };
const FIXED_CLOCK_ISO = FIXED_CLOCK_INSTANT.toISOString();

/** The first message id the fake client hands out (see fake-telegram-client). */
const FIRST_FAKE_MESSAGE_ID = 1000;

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
  const projectId = seedProject(database, SENDER_TEST_PROJECT_NAME);
  return {
    projectId,
    diskTypeId: seededDiskTypeId(database),
    dvdTypeId: mediaTypeIdByName(database, 'DVD'),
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

/** A writable stream that collects everything written to it. */
class CollectingLogStream extends Writable {
  readonly writtenText: string[] = [];

  override _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.writtenText.push(chunk.toString());
    callback();
  }

  /** All collected output as one string. */
  allText(): string {
    return this.writtenText.join('');
  }
}

/**
 * Creates a logger writing JSON lines into a collecting stream, so tests
 * can assert the sender logged a send failure (issue #36).
 *
 * @returns The logger to inject and the stream that collects its output.
 */
function createCapturingLogger(): { logger: ReturnType<typeof createAppLogger>; stream: CollectingLogStream } {
  const stream = new CollectingLogStream();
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
});