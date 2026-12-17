/**
 * End-to-end notification flow tests (issue #38).
 *
 * This is the сквозной путь (end-to-end path) of the Telegram integration
 * (issue #18): a card action through the HTTP API creates the outbox row
 * (issues #24/#25), and the outbox sender delivers it to the group chat as
 * exactly one message per event (issue #36, decision #5). The agreed test
 * seam (issue #18, Testing Decisions) is honoured literally here: the REAL
 * application runs against a REAL SQLite file with a substituted Telegram
 * client and an injected clock, actions go through the HTTP API, and every
 * assertion checks external behaviour only — the HTTP result, the database
 * state, and the fake client's records (decision #15: no test ever talks
 * to real Telegram).
 *
 * Covered scenarios (issue #38 acceptance criteria):
 * 1. intake via POST /api/receipts -> one photo message with the
 *    «Поступило · проект „X“» caption;
 * 2. handover via POST /api/receipts/:id/handover -> one photo message
 *    with the «Отдано · <тип> проект „X“» caption;
 * 3. own media («свои носители») via POST /api/receipts/own-media -> one
 *    message with the «Отданы свои носители · <тип> проект „X“» caption,
 *    with a photo when the card has one and caption-only text when it has
 *    none;
 * 4. every event produces exactly one message across the whole flow, and
 *    later cycles never re-deliver or edit anything;
 * 5. restart safety through the HTTP flow: a pending row left behind by a
 *    crashed process is delivered exactly once by a fresh application over
 *    the same database file (issue #18, decision #9: delivery is guaranteed
 *    by the database, not by process memory).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import type { AppDatabase } from '../src/db/client.js';
import { openDatabase } from '../src/db/client.js';
import { mediaTypes, outbox, users } from '../src/db/schema.js';
import type { ReceiptCard } from '../src/domain/receipts.js';
import { createAppLogger } from '../src/logging/logger.js';
import type { Clock } from '../src/telegram/clock.js';
import {
  FIXTURE_TIMESTAMP,
  MINIMAL_JPEG_BYTES,
  buildIntakeForm,
  buildOwnMediaForm,
  seededDiskTypeId,
  seedFixtureUser,
  seedProject,
} from './support/fixtures.js';
import { createFakeTelegramClient, type FakeTelegramClient } from './support/fake-telegram-client.js';
import { TEST_MEMBER, withHarness, type TestHarness } from './support/harness.js';
import { createImmediateSenderWait } from './support/sender-time.js';

/** A fixed instant so sent_at never depends on real time (issue #33). */
const FIXED_CLOCK_INSTANT = new Date('2026-12-17T12:00:00.000Z');
const FIXED_CLOCK: Clock = { now: () => FIXED_CLOCK_INSTANT };
const FIXED_CLOCK_ISO = FIXED_CLOCK_INSTANT.toISOString();

/** The first message id the fake client hands out (see fake-telegram-client). */
const FIRST_FAKE_MESSAGE_ID = 1000;

/** The second message id the fake client hands out. */
const SECOND_FAKE_MESSAGE_ID = 1001;

/** The third message id the fake client hands out. */
const THIRD_FAKE_MESSAGE_ID = 1002;

/** Project name used by the end-to-end scenarios; appears inside captions. */
const END_TO_END_PROJECT_NAME = 'Ника Диджитал';

/** Caption decision #5 fixes for the intake event (issue #18). */
const INTAKE_CAPTION = `Поступило · проект „${END_TO_END_PROJECT_NAME}“`;

/** Caption decision #5 fixes for the handover event of a «диск» receipt. */
const HANDOVER_CAPTION = `Отдано · диск проект „${END_TO_END_PROJECT_NAME}“`;

/** Caption decision #5 fixes for the own-media event of a «DVD» receipt. */
const OWN_MEDIA_CAPTION = `Отданы свои носители · DVD проект „${END_TO_END_PROJECT_NAME}“`;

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
 * Creates an intake card for a new project through the HTTP API and returns
 * the stored card body.
 *
 * @param harness The harness whose app receives the POST.
 * @param projectName Name of the project created on the spot.
 * @returns The created card body.
 * @throws Fails the test when the intake itself is rejected.
 */
async function createIntakeCardThroughApi(
  harness: TestHarness,
  projectName: string,
): Promise<ReceiptCard> {
  const form = buildIntakeForm({
    projectName,
    mediaTypeId: seededDiskTypeId(harness.database),
    quantity: 3,
  });
  const response = await harness.app.inject({
    method: 'POST',
    url: '/api/receipts',
    payload: form,
  });
  expect(response.statusCode).toBe(201);
  return response.json() as ReceiptCard;
}

/**
 * Marks an existing card handed over through the HTTP API.
 *
 * @param harness The harness whose app receives the POST.
 * @param receiptId The card to hand over.
 * @returns The handed-over card body.
 * @throws Fails the test when the handover itself is rejected.
 */
async function handoverCardThroughApi(
  harness: TestHarness,
  receiptId: number,
): Promise<ReceiptCard> {
  const response = await harness.app.inject({
    method: 'POST',
    url: `/api/receipts/${receiptId}/handover`,
    payload: { handoverNote: 'забрали со съёмки' },
  });
  expect(response.statusCode).toBe(200);
  return response.json() as ReceiptCard;
}

/**
 * Reads one outbox row by receipt id and event.
 *
 * @param database The database to query.
 * @param receiptId The receipt the notification belongs to.
 * @param event The outbox event to select.
 * @returns The stored outbox row.
 * @throws If no row with that receipt/event pair exists.
 */
function readOutboxRow(harness: TestHarness, receiptId: number, event: string) {
  const row = harness.database
    .select()
    .from(outbox)
    .where(eq(outbox.receiptId, receiptId))
    .all()
    .find((candidate) => candidate.event === event);
  if (row === undefined) {
    throw new Error(`No outbox row for receipt ${receiptId} with event "${event}"`);
  }
  return row;
}

describe('end-to-end notification flow (issue #38)', () => {
  it('delivers an intake made through real HTTP as exactly one photo message with the «Поступило» caption', async () => {
    await withHarness(
      async (harness) => {
        // The acceptance criteria ask for actions through the HTTP API, so
        // this first scenario runs over a real listening server, not just
        // light injection.
        const baseUrl = await harness.listen();
        const form = new FormData();
        form.append('projectName', END_TO_END_PROJECT_NAME);
        form.append('mediaTypeId', String(seededDiskTypeId(harness.database)));
        form.append('quantity', '3');
        form.append(
          'photo',
          new Blob([MINIMAL_JPEG_BYTES], { type: 'image/jpeg' }),
          'photo.jpg',
        );
        const response = await fetch(`${baseUrl}/api/receipts`, {
          method: 'POST',
          body: form,
        });

        expect(response.status).toBe(201);
        const card = (await response.json()) as ReceiptCard;
        expect(card.kind).toBe('intake');
        expect(card.photoPath).toMatch(/^photos\/\d{4}-\d{2}\/[0-9a-f-]{36}\.jpg$/);

        // The sender is inert until a cycle runs: creating the card must not
        // message the chat by itself.
        expect(harness.telegramClient.sentPhotoMessages).toEqual([]);
        expect(harness.telegramClient.sentTextMessages).toEqual([]);

        const summary = await harness.app.outboxSender.runCycle();
        expect(summary.examinedCount).toBe(1);
        expect(summary.sentCount).toBe(1);

        // Exactly one message: the photo uploaded from its absolute local
        // path inside the photo storage directory, plus the decision-#5
        // intake caption, and nothing sent as text.
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(1);
        expect(harness.telegramClient.sentPhotoMessages[0]!.photoPath).toBe(
          path.join(harness.photoDirectory, card.photoPath!),
        );
        expect(harness.telegramClient.sentPhotoMessages[0]!.caption).toBe(INTAKE_CAPTION);
        expect(harness.telegramClient.sentTextMessages).toEqual([]);

        // The outbox row is marked sent with the Telegram message id and
        // the injected clock's instant.
        const sentRow = readOutboxRow(harness, card.id, 'intake');
        expect(sentRow.status).toBe('sent');
        expect(sentRow.telegramMessageId).toBe(FIRST_FAKE_MESSAGE_ID);
        expect(sentRow.sentAt).toBe(FIXED_CLOCK_ISO);
      },
      { clock: FIXED_CLOCK },
    );
  });

  it('delivers a handover made through the API as exactly one photo message with the «Отдано» caption', async () => {
    await withHarness(
      async (harness) => {
        const card = await createIntakeCardThroughApi(harness, END_TO_END_PROJECT_NAME);
        await harness.app.outboxSender.runCycle();
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(1);

        const handedOverCard = await handoverCardThroughApi(harness, card.id);
        expect(handedOverCard.handoverDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

        // Nothing reaches the chat until the cycle runs.
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(1);

        const summary = await harness.app.outboxSender.runCycle();
        expect(summary.sentCount).toBe(1);

        // The handover event is its own message: two messages total now,
        // the second carrying the decision-#5 «Отдано» caption and the
        // card's photo by absolute path.
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(2);
        expect(harness.telegramClient.sentPhotoMessages[1]!.caption).toBe(HANDOVER_CAPTION);
        expect(harness.telegramClient.sentPhotoMessages[1]!.photoPath).toBe(
          path.join(harness.photoDirectory, card.photoPath!),
        );
        expect(harness.telegramClient.sentTextMessages).toEqual([]);

        // Both events are stored as sent, with increasing message ids.
        const intakeRow = readOutboxRow(harness, card.id, 'intake');
        const handoverRow = readOutboxRow(harness, card.id, 'handed_over');
        expect(intakeRow.status).toBe('sent');
        expect(intakeRow.telegramMessageId).toBe(FIRST_FAKE_MESSAGE_ID);
        expect(handoverRow.status).toBe('sent');
        expect(handoverRow.telegramMessageId).toBe(SECOND_FAKE_MESSAGE_ID);
        expect(handoverRow.sentAt).toBe(FIXED_CLOCK_ISO);
      },
      { clock: FIXED_CLOCK },
    );
  });

  it('delivers an own-media receipt with a photo as one photo message with the «Отданы свои носители» caption', async () => {
    await withHarness(
      async (harness) => {
        // Own media attaches to an existing project only (issue #25).
        seedFixtureUser(harness.database);
        const projectId = seedProject(harness.database, END_TO_END_PROJECT_NAME);

        const form = buildOwnMediaForm({
          projectId,
          mediaTypeId: mediaTypeIdByName(harness.database, 'DVD'),
          quantity: 2,
          extraFields: { handoverNote: 'свой запас, отдали напрямую' },
        });
        const response = await harness.app.inject({
          method: 'POST',
          url: '/api/receipts/own-media',
          payload: form,
        });

        expect(response.statusCode).toBe(201);
        const card = response.json() as ReceiptCard;
        expect(card.kind).toBe('own_media');
        expect(card.photoPath).toMatch(/^photos\/\d{4}-\d{2}\/[0-9a-f-]{36}\.jpg$/);

        await harness.app.outboxSender.runCycle();

        // One photo message with the decision-#5 own-media caption; the
        // card was born handed over, so there is no separate intake event.
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(1);
        expect(harness.telegramClient.sentPhotoMessages[0]!.caption).toBe(
          `Отданы свои носители · DVD проект „${END_TO_END_PROJECT_NAME}“`,
        );
        expect(harness.telegramClient.sentPhotoMessages[0]!.photoPath).toBe(
          path.join(harness.photoDirectory, card.photoPath!),
        );
        expect(harness.telegramClient.sentTextMessages).toEqual([]);

        const sentRow = readOutboxRow(harness, card.id, 'own_media_handed_over');
        expect(sentRow.status).toBe('sent');
        expect(sentRow.telegramMessageId).toBe(FIRST_FAKE_MESSAGE_ID);
        expect(sentRow.sentAt).toBe(FIXED_CLOCK_ISO);
      },
      { clock: FIXED_CLOCK },
    );
  });

  it('delivers a photo-less own-media receipt as one caption-only text message', async () => {
    await withHarness(
      async (harness) => {
        seedFixtureUser(harness.database);
        const projectId = seedProject(harness.database, END_TO_END_PROJECT_NAME);

        const form = buildOwnMediaForm({
          projectId,
          mediaTypeId: seededDiskTypeId(harness.database),
          quantity: 1,
          // The photo is optional for own media (issue #25); without one,
          // the single message per event travels as caption-only text.
          photo: null,
        });
        const response = await harness.app.inject({
          method: 'POST',
          url: '/api/receipts/own-media',
          payload: form,
        });

        expect(response.statusCode).toBe(201);
        const card = response.json() as ReceiptCard;
        expect(card.photoPath).toBeNull();

        await harness.app.outboxSender.runCycle();

        expect(harness.telegramClient.sentPhotoMessages).toEqual([]);
        expect(harness.telegramClient.sentTextMessages).toEqual([
          `Отданы свои носители · диск проект „${END_TO_END_PROJECT_NAME}“`,
        ]);

        const sentRow = readOutboxRow(harness, card.id, 'own_media_handed_over');
        expect(sentRow.status).toBe('sent');
        expect(sentRow.telegramMessageId).toBe(FIRST_FAKE_MESSAGE_ID);
        expect(sentRow.sentAt).toBe(FIXED_CLOCK_ISO);
      },
      { clock: FIXED_CLOCK },
    );
  });

  it('sends each event exactly once across the whole flow and never re-delivers on later cycles', async () => {
    await withHarness(
      async (harness) => {
        // One card travels the full lifecycle: intake, then handover, and
        // an own-media card joins the same project. Three events, three
        // messages — and nothing more, ever.
        const intakeCard = await createIntakeCardThroughApi(harness, END_TO_END_PROJECT_NAME);
        await harness.app.outboxSender.runCycle();
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(1);

        await handoverCardThroughApi(harness, intakeCard.id);
        await harness.app.outboxSender.runCycle();
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(2);

        const ownMediaForm = buildOwnMediaForm({
          projectId: intakeCard.projectId,
          mediaTypeId: mediaTypeIdByName(harness.database, 'DVD'),
          quantity: 1,
        });
        const ownMediaResponse = await harness.app.inject({
          method: 'POST',
          url: '/api/receipts/own-media',
          payload: ownMediaForm,
        });
        expect(ownMediaResponse.statusCode).toBe(201);
        const ownMediaCard = ownMediaResponse.json() as ReceiptCard;
        await harness.app.outboxSender.runCycle();

        // Exactly three messages in event order, one per event (decision
        // #5: one event becomes exactly one message).
        expect(harness.telegramClient.sentPhotoMessages.map((message) => message.caption)).toEqual([
          INTAKE_CAPTION,
          HANDOVER_CAPTION,
          `Отданы свои носители · DVD проект „${END_TO_END_PROJECT_NAME}“`,
        ]);
        expect(harness.telegramClient.sentTextMessages).toEqual([]);

        // Later cycles find nothing pending: no re-delivery, and the stored
        // message ids and sent_at instants stay untouched — the sender has
        // no edit path at all, so old messages can never change.
        for (let cycleNumber = 0; cycleNumber < 2; cycleNumber += 1) {
          const idleSummary = await harness.app.outboxSender.runCycle();
          expect(idleSummary.examinedCount).toBe(0);
          expect(idleSummary.sentCount).toBe(0);
        }
        expect(harness.telegramClient.sentPhotoMessages).toHaveLength(3);

        const intakeRow = readOutboxRow(harness, intakeCard.id, 'intake');
        const handoverRow = readOutboxRow(harness, intakeCard.id, 'handed_over');
        const ownMediaRow = readOutboxRow(harness, ownMediaCard.id, 'own_media_handed_over');
        expect([intakeRow, handoverRow, ownMediaRow].map((row) => row.status)).toEqual([
          'sent',
          'sent',
          'sent',
        ]);
        expect([intakeRow, handoverRow, ownMediaRow].map((row) => row.telegramMessageId)).toEqual([
          FIRST_FAKE_MESSAGE_ID,
          SECOND_FAKE_MESSAGE_ID,
          THIRD_FAKE_MESSAGE_ID,
        ]);
        expect([intakeRow, handoverRow, ownMediaRow].map((row) => row.sentAt)).toEqual([
          FIXED_CLOCK_ISO,
          FIXED_CLOCK_ISO,
          FIXED_CLOCK_ISO,
        ]);
      },
      { clock: FIXED_CLOCK },
    );
  });

  it('redelivers a pending row created through the HTTP flow after a restart, exactly once', async () => {
    // Restart safety end to end (issue #18, decision #9): delivery state
    // lives in the database file, never in process memory. Process 1 makes
    // an intake through the real HTTP API and its send fails, leaving the
    // row pending; process 2 opens the SAME database file afresh with a
    // brand-new application and fake client and must deliver the row
    // exactly once. The test harness cannot be reused here because it owns
    // and deletes its temporary directory on close(); both processes are
    // built through the same buildApp composition point instead.
    const temporaryDirectory = mkdtempSync(path.join(tmpdir(), 'account-disks-e2e-restart-'));
    const databasePath = path.join(temporaryDirectory, 'test.db');
    const photoStorageDirectory = path.join(temporaryDirectory, 'photo-storage');
    const silentLogger = createAppLogger({ level: 'silent' });

    /**
     * Opens the shared database file and builds the real application over
     * it (the same composition function the harness and production use).
     *
     * @param client The Telegram client this process run substitutes.
     * @returns The opened database handle and the built application.
     */
    const startProcess = (client: FakeTelegramClient): {
      database: AppDatabase;
      app: ReturnType<typeof buildApp>;
      closeDatabase: () => void;
    } => {
      const opened = openDatabase(databasePath);
      const app = buildApp({
        database: opened.database,
        memberResolver: () => TEST_MEMBER,
        photoStorageDirectory,
        telegramClient: client,
        clock: FIXED_CLOCK,
        logger: silentLogger,
        // The restart test does not exercise pacing or retries, so the
        // immediate wait keeps the cycles instant (issue #37).
        senderWait: createImmediateSenderWait(),
      });
      return { database: opened.database, app, closeDatabase: opened.close };
    };

    try {
      // Production gets the member row from the Telegram upsert and the
      // harness inserts it per test; here it is seeded once up front, and
      // the second process needs no member row at all because it only
      // drains the outbox.
      {
        const seeder = openDatabase(databasePath);
        try {
          seeder.database
            .insert(users)
            .values({
              telegramUserId: TEST_MEMBER.telegramUserId,
              firstName: 'Test Member',
              isAdmin: TEST_MEMBER.isAdmin,
              createdAt: FIXTURE_TIMESTAMP,
            })
            .run();
        } finally {
          seeder.close();
        }
      }

      // Process 1: the intake is created through the API, then the send
      // fails, so the row must survive the "crash" as pending.
      let receiptId = 0;
      {
        const firstClient = createFakeTelegramClient();
        const firstProcess = startProcess(firstClient);
        try {
          const intakeForm = buildIntakeForm({
            projectName: END_TO_END_PROJECT_NAME,
            mediaTypeId: seededDiskTypeId(firstProcess.database),
            quantity: 3,
          });
          const intakeResponse = await firstProcess.app.inject({
            method: 'POST',
            url: '/api/receipts',
            payload: intakeForm,
          });
          expect(intakeResponse.statusCode).toBe(201);
          receiptId = (intakeResponse.json() as ReceiptCard).id;

          firstClient.failNextSend(new Error('process crashed before the send landed'));
          const firstSummary = await firstProcess.app.outboxSender.runCycle();
          expect(firstSummary.sentCount).toBe(0);
          expect(firstSummary.failedCount).toBe(1);
          expect(firstClient.sentPhotoMessages).toEqual([]);
        } finally {
          await firstProcess.app.close();
          firstProcess.closeDatabase();
        }
      }

      // The row is still pending in the database file itself.
      {
        const check = openDatabase(databasePath);
        try {
          const pendingRow = check.database
            .select()
            .from(outbox)
            .where(eq(outbox.receiptId, receiptId))
            .all()
            .find((row) => row.event === 'intake');
          expect(pendingRow).toBeDefined();
          expect(pendingRow!.status).toBe('pending');
        } finally {
          check.close();
        }
      }

      // Process 2 (after the restart): a fresh application over the same
      // file delivers the pending row exactly once.
      {
        const secondClient = createFakeTelegramClient();
        const secondProcess = startProcess(secondClient);
        try {
          const secondSummary = await secondProcess.app.outboxSender.runCycle();
          expect(secondSummary.sentCount).toBe(1);
          expect(secondClient.sentPhotoMessages).toHaveLength(1);
          expect(secondClient.sentPhotoMessages[0]!.caption).toBe(INTAKE_CAPTION);

          // And exactly once: a further cycle finds nothing pending.
          const thirdSummary = await secondProcess.app.outboxSender.runCycle();
          expect(thirdSummary.examinedCount).toBe(0);
          expect(secondClient.sentPhotoMessages).toHaveLength(1);
        } finally {
          await secondProcess.app.close();
          secondProcess.closeDatabase();
        }
      }
    } finally {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });
});