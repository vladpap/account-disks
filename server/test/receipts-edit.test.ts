import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { ChangeLogEntry } from '../src/domain/change-log.js';
import type { ReceiptCard } from '../src/domain/receipts.js';
import { changeLog, mediaTypes, outbox, receipts } from '../src/db/schema.js';
import {
  FIXTURE_TIMESTAMP,
  buildIntakeForm,
  buildOwnMediaForm,
  insertFixtureRows,
  readCardHistory,
  seedFixtureUser,
  seedProject,
  seededDiskTypeId,
} from './support/fixtures.js';
import { errorCodeOf } from './support/error-body.js';
import { ADMINISTRATOR_MEMBER, TEST_MEMBER, withHarness, type TestHarness } from './support/harness.js';

/**
 * Administrator card correction (issue #28, spec story 13–14):
 * PATCH /api/receipts/:id lets an administrator fix any card field,
 * including the business dates, to correct participant mistakes. Every
 * changed field is written to the change journal (glossary:
 * «журнал изменений») as its own «edited» row with «было → стало», the
 * author, and the time; unchanged fields produce no rows. `kind` is
 * immutable after creation — the strict body schema rejects it (and every
 * other non-editable key) with 400. Participants are rejected with 403;
 * soft-deleted cards carry no special rule and stay editable for
 * administrators (decision #3 hides them from participants only).
 */

/**
 * Patches a card through the HTTP seam (PATCH /api/receipts/:id).
 *
 * @param harness The test harness.
 * @param cardId The card to correct.
 * @param body The correction body.
 * @returns The inject response.
 */
async function patchCard(harness: TestHarness, cardId: number, body: Record<string, unknown>) {
  return harness.app.inject({ method: 'PATCH', url: `/api/receipts/${cardId}`, payload: body });
}

/**
 * Extracts the «edited» entries of a card history, oldest first.
 *
 * All edits of one correction share a single timestamp (one «now» per
 * request), so the row id — not the timestamp — orders them; sorting by id
 * keeps assertions independent of the endpoint's newest-first order.
 *
 * @param history The history entries of one card.
 * @returns The «edited» entries, oldest first.
 */
function editedEntries(history: ChangeLogEntry[]): ChangeLogEntry[] {
  return history
    .filter((entry) => entry.action === 'edited')
    .sort((first, second) => first.id - second.id);
}

/**
 * Returns the id of a seeded media type by name.
 *
 * @param harness The test harness.
 * @param name The seeded media-type name (e.g. «LTO-кассета»).
 * @returns The media type id.
 * @throws Fails the test when the seeded media type is missing.
 */
function seededMediaTypeIdByName(harness: TestHarness, name: string): number {
  const mediaType = harness.database
    .select({ id: mediaTypes.id })
    .from(mediaTypes)
    .where(eq(mediaTypes.name, name))
    .get();
  expect(mediaType).toBeDefined();
  return mediaType!.id;
}

describe('receipt correction (PATCH /api/receipts/:id)', () => {
  it('corrects several fields at once and writes one «edited» row per changed field', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      const response = await patchCard(harness, rows.receiptId, {
        quantity: 5,
        naming: 'именование заказчика',
        intakeDate: '2026-01-15',
        handoverNote: 'частичная отдача',
      });

      // The response carries the updated card, the same shape as the card
      // read (GET /api/receipts/:id).
      const correctedCard: ReceiptCard = {
        id: rows.receiptId,
        kind: 'intake',
        mediaTypeId: rows.mediaTypeId,
        quantity: 5,
        projectId: rows.projectId,
        naming: 'именование заказчика',
        intakeDate: '2026-01-15',
        intakeAuthorId: rows.userId,
        intakeNote: null,
        handoverDate: null,
        handoverAuthorId: null,
        handoverNote: 'частичная отдача',
        photoPath: 'photos/2026-12/fixture.jpg',
        createdAt: FIXTURE_TIMESTAMP,
      };
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(correctedCard);

      // The stored row matches the card body.
      const storedRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, rows.receiptId))
        .all();
      expect(storedRows).toHaveLength(1);
      expect(storedRows[0]!.quantity).toBe(5);
      expect(storedRows[0]!.naming).toBe('именование заказчика');
      expect(storedRows[0]!.intakeDate).toBe('2026-01-15');
      expect(storedRows[0]!.handoverNote).toBe('частичная отдача');

      // The card read answers with the same body. The detail read carries
      // the issue #50 extension (deletedAt + author names) on top of the
      // card fields, so the comparison pins the card body.
      const readResponse = await harness.app.inject({ method: 'GET', url: `/api/receipts/${rows.receiptId}` });
      expect(readResponse.statusCode).toBe(200);
      expect(readResponse.json()).toMatchObject(correctedCard);

      // The change journal shows exactly one «edited» row per changed field
      // — «было → стало», the administrator as author, and the edit time.
      const historyResponse = await readCardHistory(harness, rows.receiptId);
      expect(historyResponse.statusCode).toBe(200);
      const history = historyResponse.json() as ChangeLogEntry[];
      expect(history).toHaveLength(4);
      // One «now» per request: all four rows share the same timestamp.
      expect(new Set(history.map((entry) => entry.timestamp)).size).toBe(1);
      expect(history[0]!.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
      const editsByField = new Map(editedEntries(history).map((entry) => [entry.field, entry]));
      expect(editsByField.size).toBe(4);
      for (const [field, expectedOldValue, expectedNewValue] of [
        ['quantity', '3', '5'],
        ['naming', null, 'именование заказчика'],
        ['intakeDate', '2026-12-17', '2026-01-15'],
        ['handoverNote', null, 'частичная отдача'],
      ] as const) {
        expect(editsByField.get(field)).toMatchObject({
          receiptId: rows.receiptId,
          authorId: ADMINISTRATOR_MEMBER.telegramUserId,
          authorName: 'Test Member',
          action: 'edited',
          field,
          oldValue: expectedOldValue,
          newValue: expectedNewValue,
        });
      }

      // An edit has no outbox event: only the three lifecycle events exist.
      const outboxRows = harness.database
        .select()
        .from(outbox)
        .where(eq(outbox.receiptId, rows.receiptId))
        .all();
      expect(outboxRows).toEqual([]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('writes no rows for fields that are absent or already equal', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      // quantity and intakeDate are provided but equal to the stored values.
      const response = await patchCard(harness, rows.receiptId, {
        quantity: 3,
        intakeDate: '2026-12-17',
      });

      expect(response.statusCode).toBe(200);
      // The unchanged card comes back as-is.
      expect(response.json()).toEqual({
        id: rows.receiptId,
        kind: 'intake',
        mediaTypeId: rows.mediaTypeId,
        quantity: 3,
        projectId: rows.projectId,
        naming: null,
        intakeDate: '2026-12-17',
        intakeAuthorId: rows.userId,
        intakeNote: null,
        handoverDate: null,
        handoverAuthorId: null,
        handoverNote: null,
        photoPath: 'photos/2026-12/fixture.jpg',
        createdAt: FIXTURE_TIMESTAMP,
      });

      // No «edited» rows: the journal of this fixture card stays empty.
      const historyResponse = await readCardHistory(harness, rows.receiptId);
      expect(historyResponse.statusCode).toBe(200);
      expect(historyResponse.json()).toEqual([]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('corrects the quantity and logs «было → стало»', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      const response = await patchCard(harness, rows.receiptId, { quantity: 7 });

      expect(response.statusCode).toBe(200);
      expect((response.json() as ReceiptCard).quantity).toBe(7);
      const history = (await readCardHistory(harness, rows.receiptId)).json() as ChangeLogEntry[];
      expect(editedEntries(history)).toEqual([
        {
          id: expect.any(Number),
          receiptId: rows.receiptId,
          timestamp: expect.any(String),
          authorId: ADMINISTRATOR_MEMBER.telegramUserId,
          authorName: 'Test Member',
          action: 'edited',
          field: 'quantity',
          oldValue: '3',
          newValue: '7',
        },
      ]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects a quantity below 1 with validation_failed and leaves the card untouched', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      const response = await patchCard(harness, rows.receiptId, { quantity: 0 });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
      const storedRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, rows.receiptId))
        .all();
      expect(storedRows[0]!.quantity).toBe(3);
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, rows.receiptId))
        .all();
      expect(logRows).toEqual([]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('corrects the media type and logs the change', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);
      const ltoTypeId = seededMediaTypeIdByName(harness, 'LTO-кассета');

      const response = await patchCard(harness, rows.receiptId, { mediaTypeId: ltoTypeId });

      expect(response.statusCode).toBe(200);
      expect((response.json() as ReceiptCard).mediaTypeId).toBe(ltoTypeId);
      const history = (await readCardHistory(harness, rows.receiptId)).json() as ChangeLogEntry[];
      expect(editedEntries(history)).toEqual([
        {
          id: expect.any(Number),
          receiptId: rows.receiptId,
          timestamp: expect.any(String),
          authorId: ADMINISTRATOR_MEMBER.telegramUserId,
          authorName: 'Test Member',
          action: 'edited',
          field: 'mediaTypeId',
          oldValue: String(rows.mediaTypeId),
          newValue: String(ltoTypeId),
        },
      ]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects an unknown media type with media_type_not_found and writes no rows', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      const response = await patchCard(harness, rows.receiptId, { mediaTypeId: 999 });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('media_type_not_found');
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, rows.receiptId))
        .all();
      expect(logRows).toEqual([]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('corrects the project and logs the change', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);
      const secondProjectId = seedProject(harness.database, 'Второй проект');

      const response = await patchCard(harness, rows.receiptId, { projectId: secondProjectId });

      expect(response.statusCode).toBe(200);
      expect((response.json() as ReceiptCard).projectId).toBe(secondProjectId);
      const history = (await readCardHistory(harness, rows.receiptId)).json() as ChangeLogEntry[];
      expect(editedEntries(history)).toEqual([
        {
          id: expect.any(Number),
          receiptId: rows.receiptId,
          timestamp: expect.any(String),
          authorId: ADMINISTRATOR_MEMBER.telegramUserId,
          authorName: 'Test Member',
          action: 'edited',
          field: 'projectId',
          oldValue: String(rows.projectId),
          newValue: String(secondProjectId),
        },
      ]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects an unknown project with project_not_found and writes no rows', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      const response = await patchCard(harness, rows.receiptId, { projectId: 999 });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('project_not_found');
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, rows.receiptId))
        .all();
      expect(logRows).toEqual([]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('corrects the business dates and logs each date change', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      const response = await patchCard(harness, rows.receiptId, {
        intakeDate: '2026-01-15',
        handoverDate: '2026-02-01',
      });

      expect(response.statusCode).toBe(200);
      const correctedCard = response.json() as ReceiptCard;
      expect(correctedCard.intakeDate).toBe('2026-01-15');
      expect(correctedCard.handoverDate).toBe('2026-02-01');
      const history = (await readCardHistory(harness, rows.receiptId)).json() as ChangeLogEntry[];
      const editsByField = new Map(editedEntries(history).map((entry) => [entry.field, entry]));
      expect(editsByField.size).toBe(2);
      expect(editsByField.get('intakeDate')).toMatchObject({
        action: 'edited',
        field: 'intakeDate',
        oldValue: '2026-12-17',
        newValue: '2026-01-15',
        authorId: ADMINISTRATOR_MEMBER.telegramUserId,
      });
      expect(editsByField.get('handoverDate')).toMatchObject({
        action: 'edited',
        field: 'handoverDate',
        oldValue: null,
        newValue: '2026-02-01',
        authorId: ADMINISTRATOR_MEMBER.telegramUserId,
      });
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects a malformed date with validation_failed', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      const response = await patchCard(harness, rows.receiptId, { intakeDate: '15.01.2026' });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects setting the intake fields of an own-media card — they stay empty', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const projectId = seedProject(harness.database, 'Альфа');

      // Own media is born with no intake date and no naming (docs/
      // data-model.md: intake_date is NULL only for own media, and naming
      // is never filled for it).
      const form = buildOwnMediaForm({
        projectId,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
      });
      const createResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });
      expect(createResponse.statusCode).toBe(201);
      const card = createResponse.json() as ReceiptCard;
      expect(card.kind).toBe('own_media');
      expect(card.intakeDate).toBeNull();
      expect(card.naming).toBeNull();

      // An edit that gives the own-media card an intake date is rejected...
      const intakeDateResponse = await patchCard(harness, card.id, { intakeDate: '2026-01-15' });
      expect(intakeDateResponse.statusCode).toBe(400);
      expect(errorCodeOf(intakeDateResponse)).toBe('validation_failed');

      // ...and so is one that gives it naming.
      const namingResponse = await patchCard(harness, card.id, { naming: 'именование заказчика' });
      expect(namingResponse.statusCode).toBe(400);
      expect(errorCodeOf(namingResponse)).toBe('validation_failed');

      // The rejected edits wrote nothing: the card keeps its own-media
      // shape and the journal holds no «edited» rows.
      const storedRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, card.id))
        .all();
      expect(storedRows[0]!.intakeDate).toBeNull();
      expect(storedRows[0]!.naming).toBeNull();
      const history = (await readCardHistory(harness, card.id)).json() as ChangeLogEntry[];
      expect(history.filter((entry) => entry.action === 'edited')).toHaveLength(0);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('lets an administrator set the intake fields of an intake card', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      // Intake cards are unaffected by the own-media shape rule: the
      // administrator may set (and later correct) intakeDate and naming.
      const response = await patchCard(harness, rows.receiptId, {
        intakeDate: '2026-01-15',
        naming: 'именование заказчика',
      });

      expect(response.statusCode).toBe(200);
      const correctedCard = response.json() as ReceiptCard;
      expect(correctedCard.intakeDate).toBe('2026-01-15');
      expect(correctedCard.naming).toBe('именование заказчика');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects kind in the body — kind is immutable after creation', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      const response = await patchCard(harness, rows.receiptId, { kind: 'own_media' });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
      const storedRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, rows.receiptId))
        .all();
      expect(storedRows[0]!.kind).toBe('intake');
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, rows.receiptId))
        .all();
      expect(logRows).toEqual([]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects other non-editable fields (photoPath, deletedAt, author ids) with validation_failed', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      for (const body of [
        { photoPath: 'photos/2026-12/other.jpg' },
        { deletedAt: FIXTURE_TIMESTAMP },
        { deletedBy: ADMINISTRATOR_MEMBER.telegramUserId },
        { intakeAuthorId: TEST_MEMBER.telegramUserId },
        { handoverAuthorId: ADMINISTRATOR_MEMBER.telegramUserId },
      ]) {
        const response = await patchCard(harness, rows.receiptId, body);
        expect(response.statusCode).toBe(400);
        expect(errorCodeOf(response)).toBe('validation_failed');
      }
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects an empty correction body with validation_failed — at least one field is required', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      const response = await patchCard(harness, rows.receiptId, {});

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('clears a text field when the body provides an empty string', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      const firstResponse = await patchCard(harness, rows.receiptId, { naming: 'старое именование' });
      expect(firstResponse.statusCode).toBe(200);
      expect((firstResponse.json() as ReceiptCard).naming).toBe('старое именование');

      // The existing convention: an empty (or whitespace-only) text field
      // stores as null and clears the field.
      const secondResponse = await patchCard(harness, rows.receiptId, { naming: '   ' });
      expect(secondResponse.statusCode).toBe(200);
      expect((secondResponse.json() as ReceiptCard).naming).toBeNull();

      // Both corrections are logged; the journal only grows.
      const history = (await readCardHistory(harness, rows.receiptId)).json() as ChangeLogEntry[];
      const edits = editedEntries(history);
      expect(edits).toHaveLength(2);
      expect(edits[0]).toMatchObject({ field: 'naming', oldValue: null, newValue: 'старое именование' });
      expect(edits[1]).toMatchObject({ field: 'naming', oldValue: 'старое именование', newValue: null });
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('records the correction next to the card lifecycle rows', async () => {
    await withHarness(async (harness) => {
      // Create an intake card through the HTTP seam as the administrator.
      const form = buildIntakeForm({
        projectName: 'Альфа',
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 3,
      });
      const createResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });
      expect(createResponse.statusCode).toBe(201);
      const card = createResponse.json() as ReceiptCard;

      const patchResponse = await patchCard(harness, card.id, { quantity: 10 });
      expect(patchResponse.statusCode).toBe(200);

      const historyResponse = await readCardHistory(harness, card.id);
      expect(historyResponse.statusCode).toBe(200);
      const entries = historyResponse.json() as ChangeLogEntry[];
      // Newest first: the edit sits above the card's «created» row.
      expect(entries.map((entry) => entry.action)).toEqual(['edited', 'created']);
      expect(entries[0]).toMatchObject({
        receiptId: card.id,
        authorId: ADMINISTRATOR_MEMBER.telegramUserId,
        action: 'edited',
        field: 'quantity',
        oldValue: '3',
        newValue: '10',
      });
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('lets an administrator correct a softly deleted card', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);
      // Soft delete (decision #3), stamped the same way the card-read tests
      // stamp it.
      harness.database
        .update(receipts)
        .set({ deletedAt: FIXTURE_TIMESTAMP, deletedBy: ADMINISTRATOR_MEMBER.telegramUserId })
        .where(eq(receipts.id, rows.receiptId))
        .run();

      const response = await patchCard(harness, rows.receiptId, { quantity: 4 });

      // Deleted cards carry no special rule: administrators may edit them.
      expect(response.statusCode).toBe(200);
      expect((response.json() as ReceiptCard).quantity).toBe(4);
      const history = (await readCardHistory(harness, rows.receiptId)).json() as ChangeLogEntry[];
      expect(editedEntries(history)).toHaveLength(1);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects a participant with 403 forbidden', async () => {
    await withHarness(async (harness) => {
      const rows = insertFixtureRows(harness.database);

      const response = await patchCard(harness, rows.receiptId, { quantity: 5 });

      expect(response.statusCode).toBe(403);
      expect(errorCodeOf(response)).toBe('forbidden');
      // The card and the journal are untouched.
      const storedRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, rows.receiptId))
        .all();
      expect(storedRows[0]!.quantity).toBe(3);
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, rows.receiptId))
        .all();
      expect(logRows).toEqual([]);
    }, { member: TEST_MEMBER });
  });

  it('answers 404 receipt_not_found for an unknown card id', async () => {
    await withHarness(async (harness) => {
      const response = await patchCard(harness, 999, { quantity: 5 });

      expect(response.statusCode).toBe(404);
      expect(errorCodeOf(response)).toBe('receipt_not_found');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects an unauthenticated correction with 401', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'PATCH',
        url: '/api/receipts/1',
        payload: { quantity: 5 },
      });

      expect(response.statusCode).toBe(401);
      expect(errorCodeOf(response)).toBe('unauthenticated');
    }, { member: null });
  });
});