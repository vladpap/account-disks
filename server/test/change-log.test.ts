import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { ChangeLogEntry } from '../src/domain/change-log.js';
import { changeLog, receipts, users } from '../src/db/schema.js';
import {
  FIXTURE_TIMESTAMP,
  FIXTURE_USER_ID,
  insertFixtureRows,
  readCardHistory,
  recordIntakeCard,
  seedFixtureUser,
} from './support/fixtures.js';
import { errorCodeOf } from './support/error-body.js';
import { ADMINISTRATOR_MEMBER, TEST_MEMBER, withHarness } from './support/harness.js';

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
 *
 * Every entry carries its author's display name (issue #53, the issue
 * #71 format `firstName (@username)`): the journal screen shows the
 * «автор» column without a second round trip. The tests pin the label
 * for both username shapes and the batched resolution across authors.
 */

describe('receipt change history (GET /api/receipts/:id/log)', () => {
  it('shows the intake entry after a successful intake', async () => {
    await withHarness(async (harness) => {
      const created = await recordIntakeCard(harness, { projectName: 'Альфа', quantity: 2 });

      const response = await readCardHistory(harness, created.id);

      expect(response.statusCode).toBe(200);
      // The entry carries the intake time (UTC, the card's own creation
      // instant), the author with its resolved display name (issue #53),
      // the action, and no per-field values.
      expect(response.json()).toEqual([
        {
          id: expect.any(Number),
          receiptId: created.id,
          timestamp: created.createdAt,
          authorId: TEST_MEMBER.telegramUserId,
          authorName: 'Test Member',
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
      const card = await recordIntakeCard(harness, { projectName: 'Альфа' });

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
          authorName: 'Fixture User',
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
          authorName: 'Fixture User',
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
      const card = await recordIntakeCard(harness, { projectName: 'Альфа' });

      // Soft-delete the card (decision #3), stamped the same way the
      // card-read tests stamp it.
      harness.database
        .update(receipts)
        .set({ deletedAt: FIXTURE_TIMESTAMP, deletedBy: TEST_MEMBER.telegramUserId })
        .where(eq(receipts.id, card.id))
        .run();

      const response = await readCardHistory(harness, card.id);

      expect(response.statusCode).toBe(404);
      expect(errorCodeOf(response)).toBe('receipt_not_found');
    });
  });

  it('answers 404 receipt_not_found for an unknown card id', async () => {
    await withHarness(async (harness) => {
      const response = await readCardHistory(harness, 999);

      expect(response.statusCode).toBe(404);
      expect(errorCodeOf(response)).toBe('receipt_not_found');
    });
  });

  it('rejects a malformed card id with a validation error', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts/not-a-number/log',
      });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
    });
  });

  it('rejects an unauthenticated history request with 401', async () => {
    await withHarness(async (harness) => {
      const response = await readCardHistory(harness, 1);

      expect(response.statusCode).toBe(401);
      expect(errorCodeOf(response)).toBe('unauthenticated');
    }, { member: null });
  });
});

describe('global change journal (GET /api/change-log)', () => {
  it('lists the entries of every card newest first for an administrator', async () => {
    await withHarness(async (harness) => {
      const firstCard = await recordIntakeCard(harness, { projectName: 'Альфа' });
      const secondCard = await recordIntakeCard(harness, { projectName: 'Бета' });

      const response = await harness.app.inject({ method: 'GET', url: '/api/change-log' });

      expect(response.statusCode).toBe(200);
      const entries = response.json() as ChangeLogEntry[];
      // Entries carry their receipt id so clients can link them back.
      expect(entries.map((entry) => entry.receiptId)).toEqual([secondCard.id, firstCard.id]);
      expect(entries[0]!.action).toBe('created');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('resolves the display author name of every entry', async () => {
    await withHarness(async (harness) => {
      const card = await recordIntakeCard(harness, { projectName: 'Альфа' });

      const response = await harness.app.inject({ method: 'GET', url: '/api/change-log' });

      expect(response.statusCode).toBe(200);
      const entries = response.json() as ChangeLogEntry[];
      expect(entries).toHaveLength(1);
      // The harness seeds every member as «Test Member» without a
      // username, so the label degrades to the plain first name (the
      // issue #71 display format the journal screen shows as «автор»).
      expect(entries[0]!.authorId).toBe(ADMINISTRATOR_MEMBER.telegramUserId);
      expect(entries[0]!.authorName).toBe('Test Member');
      expect(entries[0]!.receiptId).toBe(card.id);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('formats the author name with the Telegram username when present', async () => {
    await withHarness(async (harness) => {
      // Give the acting administrator a Telegram username: the journal
      // label must carry it, like the card list's authorName does
      // (issue #71 format, shared with issue #53).
      harness.database
        .update(users)
        .set({ username: 'admin_nika' })
        .where(eq(users.telegramUserId, ADMINISTRATOR_MEMBER.telegramUserId))
        .run();
      await recordIntakeCard(harness, { projectName: 'Альфа' });

      const response = await harness.app.inject({ method: 'GET', url: '/api/change-log' });

      expect(response.statusCode).toBe(200);
      const entries = response.json() as ChangeLogEntry[];
      expect(entries[0]!.authorName).toBe('Test Member (@admin_nika)');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('resolves the authors of entries from different members in one read', async () => {
    await withHarness(async (harness) => {
      const card = await recordIntakeCard(harness, { projectName: 'Альфа' });
      // A second author: the fixture user, seeded without a username.
      seedFixtureUser(harness.database);
      harness.database
        .insert(changeLog)
        .values({
          receiptId: card.id,
          timestamp: FIXTURE_TIMESTAMP,
          authorId: FIXTURE_USER_ID,
          action: 'edited',
          field: 'quantity',
          oldValue: '1',
          newValue: '2',
        })
        .run();

      const response = await harness.app.inject({ method: 'GET', url: '/api/change-log' });

      expect(response.statusCode).toBe(200);
      const entries = response.json() as ChangeLogEntry[];
      // Newest first: the fixture entry (FIXTURE_TIMESTAMP, 2026-12-17)
      // is older than the intake recorded moments ago, so both authors
      // appear in one batched read with their own labels.
      expect(entries.map((entry) => entry.authorId)).toEqual([
        ADMINISTRATOR_MEMBER.telegramUserId,
        FIXTURE_USER_ID,
      ]);
      expect(entries.map((entry) => entry.authorName)).toEqual(['Test Member', 'Fixture User']);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('includes the entries of softly deleted cards for an administrator', async () => {
    await withHarness(async (harness) => {
      const card = await recordIntakeCard(harness, { projectName: 'Альфа' });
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
      expect(errorCodeOf(response)).toBe('forbidden');
    }, { member: TEST_MEMBER });
  });

  it('rejects an unauthenticated journal request with 401', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({ method: 'GET', url: '/api/change-log' });

      expect(response.statusCode).toBe(401);
      expect(errorCodeOf(response)).toBe('unauthenticated');
    }, { member: null });
  });
});

describe('change log append-only behavior (issue #27)', () => {
  it('keeps earlier entries untouched when a new action is recorded', async () => {
    await withHarness(async (harness) => {
      const card = await recordIntakeCard(harness, { projectName: 'Альфа' });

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