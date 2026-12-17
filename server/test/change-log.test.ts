import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { ChangeLogEntry } from '../src/domain/change-log.js';
import type { ReceiptCard } from '../src/domain/receipts.js';
import { changeLog, receipts } from '../src/db/schema.js';
import {
  FIXTURE_TIMESTAMP,
  FIXTURE_USER_ID,
  buildIntakeForm,
  insertFixtureRows,
  seededDiskTypeId,
} from './support/fixtures.js';
import { ADMINISTRATOR_MEMBER, TEST_MEMBER, withHarness, type TestHarness } from './support/harness.js';

/**
 * Change-log endpoints (issue #27, glossary: «журнал изменений»):
 * GET /api/receipts/:id/log answers with the immutable history of one card
 * — time (UTC), author, action, and «было → стало» per field for edits;
 * GET /api/change-log answers with the global journal across every card,
 * administrators only. Visibility of a card's history follows the card-read
 * rule (decision #3): a deleted card's history is hidden from participants
 * behind the same 404 as the card read. The change log is INSERT-only at
 * the application level; the append-only test pins that earlier entries
 * survive later actions untouched.
 */

/**
 * Records an intake card through the HTTP seam (POST /api/receipts).
 *
 * @param harness The test harness.
 * @param projectName Name of the new project for the intake form.
 * @param quantity Batch size of the intake.
 * @returns The created receipt card.
 */
async function recordIntakeCard(harness: TestHarness, projectName: string, quantity = 1): Promise<ReceiptCard> {
  const form = buildIntakeForm({
    projectName,
    mediaTypeId: seededDiskTypeId(harness.database),
    quantity,
  });
  const response = await harness.app.inject({ method: 'POST', url: '/api/receipts', payload: form });
  expect(response.statusCode).toBe(201);
  return response.json() as ReceiptCard;
}

/**
 * Reads one card's change history through the HTTP seam.
 *
 * @param harness The test harness.
 * @param cardId The card whose history to read.
 * @returns The inject response.
 */
async function readCardHistory(harness: TestHarness, cardId: number) {
  return harness.app.inject({ method: 'GET', url: `/api/receipts/${cardId}/log` });
}

describe('receipt change history (GET /api/receipts/:id/log)', () => {
  it('shows the intake entry after a successful intake', async () => {
    await withHarness(async (harness) => {
      const created = await recordIntakeCard(harness, 'Альфа', 2);

      const response = await readCardHistory(harness, created.id);

      expect(response.statusCode).toBe(200);
      // The entry carries the intake time (UTC, the card's own creation
      // instant), the author, the action, and no per-field values.
      expect(response.json()).toEqual([
        {
          id: expect.any(Number),
          receiptId: created.id,
          timestamp: created.createdAt,
          authorId: TEST_MEMBER.telegramUserId,
          action: 'created',
          field: null,
          oldValue: null,
          newValue: null,
        },
      ]);
    });
  });

  it('shows both actions after a handover, newest first', async () => {
    await withHarness(async (harness) => {
      const card = await recordIntakeCard(harness, 'Альфа');

      const handoverResponse = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/handover`,
        payload: {},
      });
      expect(handoverResponse.statusCode).toBe(200);

      const response = await readCardHistory(harness, card.id);

      expect(response.statusCode).toBe(200);
      const entries = response.json() as ChangeLogEntry[];
      expect(entries.map((entry) => entry.action)).toEqual(['handed_over', 'created']);
      // Newest first holds even when both actions share a millisecond: the
      // row id is the tie-break.
      expect(entries[0]!.id).toBeGreaterThan(entries[1]!.id);
      expect(entries[0]!.authorId).toBe(TEST_MEMBER.telegramUserId);
      expect(entries[0]!.receiptId).toBe(card.id);
      expect(entries[1]).toMatchObject({
        receiptId: card.id,
        timestamp: card.createdAt,
        authorId: TEST_MEMBER.telegramUserId,
        action: 'created',
        field: null,
        oldValue: null,
        newValue: null,
      });
    });
  });

  it('lets a participant read the history of a card created by another member', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);
      harness.database
        .insert(changeLog)
        .values({
          receiptId: rows.receiptId,
          timestamp: FIXTURE_TIMESTAMP,
          authorId: FIXTURE_USER_ID,
          action: 'created',
          field: null,
          oldValue: null,
          newValue: null,
        })
        .run();

      const response = await readCardHistory(harness, rows.receiptId);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual([
        {
          id: expect.any(Number),
          receiptId: rows.receiptId,
          timestamp: FIXTURE_TIMESTAMP,
          authorId: FIXTURE_USER_ID,
          action: 'created',
          field: null,
          oldValue: null,
          newValue: null,
        },
      ]);
    });
  });

  it('exposes per-field «было → стало» values of an edited entry', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);
      // The admin-corrections slice (issue #28) writes «edited» rows; until
      // it lands, the test seeds the row directly to pin the read contract.
      harness.database
        .insert(changeLog)
        .values({
          receiptId: rows.receiptId,
          timestamp: FIXTURE_TIMESTAMP,
          authorId: FIXTURE_USER_ID,
          action: 'edited',
          field: 'quantity',
          oldValue: '3',
          newValue: '5',
        })
        .run();

      const response = await readCardHistory(harness, rows.receiptId);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual([
        {
          id: expect.any(Number),
          receiptId: rows.receiptId,
          timestamp: FIXTURE_TIMESTAMP,
          authorId: FIXTURE_USER_ID,
          action: 'edited',
          field: 'quantity',
          oldValue: '3',
          newValue: '5',
        },
      ]);
    });
  });

  it('hides a deleted card\'s history from participants with 404 receipt_not_found', async () => {
    await withHarness(async (harness) => {
      const card = await recordIntakeCard(harness, 'Альфа');

      // Soft-delete the card (decision #3), stamped the same way the
      // card-read tests stamp it.
      harness.database
        .update(receipts)
        .set({ deletedAt: FIXTURE_TIMESTAMP, deletedBy: TEST_MEMBER.telegramUserId })
        .where(eq(receipts.id, card.id))
        .run();

      const response = await readCardHistory(harness, card.id);

      expect(response.statusCode).toBe(404);
      expect((response.json() as { error: { code: string } }).error.code).toBe('receipt_not_found');
    });
  });

  it('answers 404 receipt_not_found for an unknown card id', async () => {
    await withHarness(async (harness) => {
      const response = await readCardHistory(harness, 999);

      expect(response.statusCode).toBe(404);
      expect((response.json() as { error: { code: string } }).error.code).toBe('receipt_not_found');
    });
  });

  it('rejects a malformed card id with a validation error', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts/not-a-number/log',
      });

      expect(response.statusCode).toBe(400);
      expect((response.json() as { error: { code: string } }).error.code).toBe('validation_failed');
    });
  });

  it('rejects an unauthenticated history request with 401', async () => {
    await withHarness(async (harness) => {
      const response = await readCardHistory(harness, 1);

      expect(response.statusCode).toBe(401);
      expect((response.json() as { error: { code: string } }).error.code).toBe('unauthenticated');
    }, { member: null });
  });
});

describe('global change journal (GET /api/change-log)', () => {
  it('lists the entries of every card newest first for an administrator', async () => {
    await withHarness(async (harness) => {
      const firstCard = await recordIntakeCard(harness, 'Альфа');
      const secondCard = await recordIntakeCard(harness, 'Бета');

      const response = await harness.app.inject({ method: 'GET', url: '/api/change-log' });

      expect(response.statusCode).toBe(200);
      const entries = response.json() as ChangeLogEntry[];
      // Entries carry their receipt id so clients can link them back.
      expect(entries.map((entry) => entry.receiptId)).toEqual([secondCard.id, firstCard.id]);
      expect(entries[0]!.action).toBe('created');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('includes the entries of softly deleted cards for an administrator', async () => {
    await withHarness(async (harness) => {
      const card = await recordIntakeCard(harness, 'Альфа');
      harness.database
        .update(receipts)
        .set({ deletedAt: FIXTURE_TIMESTAMP, deletedBy: ADMINISTRATOR_MEMBER.telegramUserId })
        .where(eq(receipts.id, card.id))
        .run();

      const response = await harness.app.inject({ method: 'GET', url: '/api/change-log' });

      // The journal is administrator-only, and deleted cards are visible to
      // administrators (decision #3), so their entries stay in the journal.
      expect(response.statusCode).toBe(200);
      expect((response.json() as ChangeLogEntry[]).map((entry) => entry.receiptId)).toEqual([card.id]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('answers with an empty list when nothing has been recorded', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({ method: 'GET', url: '/api/change-log' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual([]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects a participant with 403 forbidden', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({ method: 'GET', url: '/api/change-log' });

      expect(response.statusCode).toBe(403);
      expect((response.json() as { error: { code: string } }).error.code).toBe('forbidden');
    }, { member: TEST_MEMBER });
  });

  it('rejects an unauthenticated journal request with 401', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({ method: 'GET', url: '/api/change-log' });

      expect(response.statusCode).toBe(401);
      expect((response.json() as { error: { code: string } }).error.code).toBe('unauthenticated');
    }, { member: null });
  });
});

describe('change log append-only behavior (issue #27)', () => {
  it('keeps earlier entries untouched when a new action is recorded', async () => {
    await withHarness(async (harness) => {
      const card = await recordIntakeCard(harness, 'Альфа');

      const entriesAfterIntake = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, card.id))
        .orderBy(changeLog.id)
        .all();
      expect(entriesAfterIntake).toHaveLength(1);
      const intakeEntry = entriesAfterIntake[0];
      expect(intakeEntry).toBeDefined();

      const handoverResponse = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/handover`,
        payload: {},
      });
      expect(handoverResponse.statusCode).toBe(200);

      const entriesAfterHandover = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, card.id))
        .orderBy(changeLog.id)
        .all();
      expect(entriesAfterHandover).toHaveLength(2);
      // The journal only grows: the intake entry is byte-identical after the
      // handover, and the new entry is appended with a larger id.
      expect(entriesAfterHandover[0]).toEqual(intakeEntry);
      expect(entriesAfterHandover[1]!.id).toBeGreaterThan(intakeEntry!.id);
      expect(entriesAfterHandover[1]!.action).toBe('handed_over');
    });
  });
});