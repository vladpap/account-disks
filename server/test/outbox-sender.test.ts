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
});