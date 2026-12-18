import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayInMoscow } from '../src/domain/dates.js';
import type { ReceiptCard } from '../src/domain/receipts.js';
import { changeLog, outbox, receipts } from '../src/db/schema.js';
import {
  FIXTURE_TIMESTAMP,
  buildIntakeForm,
  buildOwnMediaForm,
  seededDiskTypeId,
  seedFixtureUser,
  seedProject,
} from './support/fixtures.js';
import { TEST_MEMBER, withHarness, type TestHarness } from './support/harness.js';

/**
 * Receipt handover (issue #25): POST /api/receipts/:id/handover marks a
 * «в наличии» card as handed over — date is «сегодня» in Europe/Moscow,
 * author is the authenticated member, the note (including a partial-
 * handover description) is free text. The card update, the «handed_over»
 * change-log entry, and the «handed_over» outbox row share one
 * transaction. Re-marking is impossible (decision #7).
 */

/**
 * Creates an intake card through the public API and returns it.
 *
 * @param harness The harness to create the card in.
 * @param projectName Name of the project the card is created for.
 * @returns The created card body.
 * @throws Fails the test when the intake itself is rejected.
 */
async function createIntakeCard(harness: TestHarness, projectName: string): Promise<ReceiptCard> {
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

describe('receipt handover (POST /api/receipts/:id/handover)', () => {
  it('marks the card handed over with today\'s Moscow date, the author, and the note', async () => {
    await withHarness(async (harness) => {
      const card = await createIntakeCard(harness, 'Альфа');

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/handover`,
        payload: { handoverNote: 'забрали со съёмки' },
      });

      expect(response.statusCode).toBe(200);
      const handedOverCard = response.json() as ReceiptCard;

      // The handover half of the card is stamped by the server.
      expect(handedOverCard.handoverDate).toBe(todayInMoscow());
      expect(handedOverCard.handoverAuthorId).toBe(TEST_MEMBER.telegramUserId);
      expect(handedOverCard.handoverNote).toBe('забрали со съёмки');

      // The intake half is untouched.
      expect(handedOverCard.id).toBe(card.id);
      expect(handedOverCard.kind).toBe('intake');
      expect(handedOverCard.quantity).toBe(card.quantity);
      expect(handedOverCard.intakeDate).toBe(card.intakeDate);
      expect(handedOverCard.intakeAuthorId).toBe(card.intakeAuthorId);
      expect(handedOverCard.photoPath).toBe(card.photoPath);

      // The stored row matches the card body.
      const receiptRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, card.id))
        .all();
      expect(receiptRows).toHaveLength(1);
      expect(receiptRows[0]!.handoverDate).toBe(handedOverCard.handoverDate);
      expect(receiptRows[0]!.handoverAuthorId).toBe(TEST_MEMBER.telegramUserId);
      expect(receiptRows[0]!.handoverNote).toBe('забрали со съёмки');

      // Exactly one «handed_over» change-log entry next to the intake's «created».
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, card.id))
        .orderBy(changeLog.id)
        .all();
      expect(logRows).toHaveLength(2);
      expect(logRows[0]!.action).toBe('created');
      expect(logRows[1]!.action).toBe('handed_over');
      expect(logRows[1]!.authorId).toBe(TEST_MEMBER.telegramUserId);
      expect(logRows[1]!.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);

      // Exactly one pending «handed_over» outbox row next to the intake's.
      const outboxRows = harness.database
        .select()
        .from(outbox)
        .where(eq(outbox.receiptId, card.id))
        .all();
      expect(outboxRows).toHaveLength(2);
      const handoverOutboxRow = outboxRows.find((row) => row.event === 'handed_over');
      expect(handoverOutboxRow).toBeDefined();
      expect(handoverOutboxRow!.status).toBe('pending');
      expect(handoverOutboxRow!.attempts).toBe(0);
    });
  });

  it('rejects a second handover with a structured error', async () => {
    await withHarness(async (harness) => {
      const card = await createIntakeCard(harness, 'Альфа');

      const firstResponse = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/handover`,
        payload: { handoverNote: 'полностью' },
      });
      expect(firstResponse.statusCode).toBe(200);

      const secondResponse = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/handover`,
        payload: { handoverNote: 'ещё раз' },
      });

      expect(secondResponse.statusCode).toBe(409);
      const body = secondResponse.json() as { error: { code: string } };
      expect(body.error.code).toBe('handover_already_marked');

      // The rejected attempt wrote nothing: one handover change-log entry and
      // one handover outbox row, and the card still carries the first note.
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, card.id))
        .all();
      expect(logRows.filter((row) => row.action === 'handed_over')).toHaveLength(1);

      const outboxRows = harness.database
        .select()
        .from(outbox)
        .where(eq(outbox.receiptId, card.id))
        .all();
      expect(outboxRows.filter((row) => row.event === 'handed_over')).toHaveLength(1);

      const receiptRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, card.id))
        .all();
      expect(receiptRows[0]!.handoverNote).toBe('полностью');
    });
  });

  it('describes a partial handover in the note only, leaving quantity and records untouched', async () => {
    await withHarness(async (harness) => {
      const card = await createIntakeCard(harness, 'Альфа');

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/handover`,
        payload: { handoverNote: 'отдали 2 из 3, остаток вернут' },
      });

      expect(response.statusCode).toBe(200);
      const handedOverCard = response.json() as ReceiptCard;
      expect(handedOverCard.quantity).toBe(3);
      expect(handedOverCard.handoverNote).toBe('отдали 2 из 3, остаток вернут');

      // A partial handover creates no additional records (decision #7).
      expect(harness.database.select().from(receipts).all()).toHaveLength(1);
      const outboxRows = harness.database
        .select()
        .from(outbox)
        .where(eq(outbox.receiptId, card.id))
        .all();
      expect(outboxRows.filter((row) => row.event === 'handed_over')).toHaveLength(1);
    });
  });

  it('accepts a handover without a note', async () => {
    await withHarness(async (harness) => {
      const card = await createIntakeCard(harness, 'Альфа');

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/handover`,
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      const handedOverCard = response.json() as ReceiptCard;
      expect(handedOverCard.handoverNote).toBeNull();
      expect(handedOverCard.handoverDate).toBe(todayInMoscow());
    });
  });

  it('accepts a handover sent without a body', async () => {
    await withHarness(async (harness) => {
      const card = await createIntakeCard(harness, 'Альфа');

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/handover`,
      });

      // The note is optional, so a bodyless request is a valid handover.
      expect(response.statusCode).toBe(200);
    });
  });

  it('answers 404 receipt_not_found for an unknown card', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/999/handover',
        payload: {},
      });

      expect(response.statusCode).toBe(404);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('receipt_not_found');
    });
  });

  it('rejects a handover on a softly deleted card (not «в наличии»)', async () => {
    await withHarness(async (harness) => {
      const card = await createIntakeCard(harness, 'Альфа');

      // Soft-delete the card the way the read tests do (decision #3); the
      // deletion itself arrives with issue #29.
      harness.database
        .update(receipts)
        .set({ deletedAt: FIXTURE_TIMESTAMP, deletedBy: TEST_MEMBER.telegramUserId })
        .where(eq(receipts.id, card.id))
        .run();

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/handover`,
        payload: {},
      });

      expect(response.statusCode).toBe(404);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('receipt_not_found');
    });
  });

  it('rejects a handover on an own-media card whose handover date was cleared', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const existingProjectId = seedProject(harness.database, 'Альфа');

      // Create an own-media card, then clear its handover date directly in
      // the database: the anomalous state is unreachable through the API
      // (own media is born handed over), but the domain must still refuse
      // the handover — «отдача» closes only «в наличии» intake cards
      // (glossary), and the outbox UNIQUE backstop does not fire here
      // because own media carries the own_media_handed_over event.
      const form = buildOwnMediaForm({
        projectId: existingProjectId,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
        photo: null,
      });
      const createResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });
      expect(createResponse.statusCode).toBe(201);
      const card = createResponse.json() as ReceiptCard;

      harness.database
        .update(receipts)
        .set({ handoverDate: null, handoverAuthorId: null, handoverNote: null })
        .where(eq(receipts.id, card.id))
        .run();

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/handover`,
        payload: {},
      });

      expect(response.statusCode).toBe(409);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('handover_not_allowed');

      // The rejected handover wrote nothing.
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, card.id))
        .all();
      expect(logRows.filter((row) => row.action === 'handed_over')).toHaveLength(0);
      const outboxRows = harness.database
        .select()
        .from(outbox)
        .where(eq(outbox.receiptId, card.id))
        .all();
      expect(outboxRows.filter((row) => row.event === 'handed_over')).toHaveLength(0);
    });
  });

  it('rejects an unauthenticated handover with 401', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/1/handover',
        payload: {},
      });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unauthenticated');
    }, { member: null });
  });
});