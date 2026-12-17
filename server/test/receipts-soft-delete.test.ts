import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { Member } from '../src/auth/member.js';
import { openDatabase, type AppDatabase } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import type { ChangeLogEntry } from '../src/domain/change-log.js';
import type { AdminReceiptCard } from '../src/domain/receipts-admin.js';
import type { InStockCounter, ReceiptCard } from '../src/domain/receipts.js';
import type { ReceiptListResponse } from '../src/routes/receipts.js';
import { FIXTURE_TIMESTAMP, buildIntakeForm, seededDiskTypeId } from './support/fixtures.js';
import {
  ADMINISTRATOR_MEMBER,
  TEMPORARY_DIRECTORY_PREFIX,
  TEST_MEMBER,
} from './support/harness.js';

/**
 * Soft delete and restore of receipt cards (issue #29, spec #17 stories
 * 15–16, decision #3): an administrator softly deletes a card
 * (DELETE /api/receipts/:id — the data stays, deleted_at/deleted_by are
 * stamped, a «deleted» journal entry is recorded) and can bring it back
 * (POST /api/receipts/:id/restore — the stamp is cleared, a «restored»
 * entry is recorded). Deleted cards stay invisible to participants (read
 * and list) and out of the «в наличии» counter; only administrators may
 * call either endpoint (403 for participants, 401 without identity).
 *
 * The tests run against the real application over HTTP (app.inject). The
 * flow needs the administrator and a participant to act against the SAME
 * database in turn, so these tests use a local switchable harness (see
 * createSwitchableHarness) instead of the shared single-member one.
 */

/** A test harness whose authenticated member switches between requests. */
interface SwitchableHarness {
  /** The Fastify application under test. */
  app: FastifyInstance;
  /** The same Drizzle instance the application queries. */
  database: AppDatabase;
  /** Sets the member every subsequent request is authenticated as. */
  actAs(member: Member | null): void;
  /** Stops the application and releases all resources. */
  close(): Promise<void>;
}

/**
 * Creates a harness composed like the shared one (buildApp over a temporary
 * SQLite file), with one difference: the member resolver reads a mutable
 * variable, so a test can act as the administrator and then as a participant
 * against the same database — the soft-delete/restore flow needs exactly
 * that (an admin deletes a card; a participant must stop seeing it). Both
 * test members are seeded into users so foreign keys pass for both roles.
 *
 * @returns The switchable harness; call close() when the test finishes.
 */
function createSwitchableHarness(): SwitchableHarness {
  let actor: Member | null = TEST_MEMBER;
  const temporaryDirectory = mkdtempSync(path.join(tmpdir(), TEMPORARY_DIRECTORY_PREFIX));
  const databasePath = path.join(temporaryDirectory, 'test.db');
  const photoDirectory = path.join(temporaryDirectory, 'photo-storage');
  const { database, close: closeDatabase } = openDatabase(databasePath);
  for (const member of [TEST_MEMBER, ADMINISTRATOR_MEMBER]) {
    database
      .insert(users)
      .values({
        telegramUserId: member.telegramUserId,
        firstName: 'Test Member',
        isAdmin: member.isAdmin,
        createdAt: FIXTURE_TIMESTAMP,
      })
      .run();
  }
  const app = buildApp({ database, memberResolver: () => actor, photoStorageDirectory: photoDirectory });

  return {
    app,
    database,
    actAs(member) {
      actor = member;
    },
    async close() {
      await app.close();
      closeDatabase();
      rmSync(temporaryDirectory, { recursive: true, force: true });
    },
  };
}

/**
 * Runs one test against a switchable harness and always closes it after.
 *
 * @param run The test body; receives the harness.
 */
async function withSwitchableHarness(run: (harness: SwitchableHarness) => Promise<void>): Promise<void> {
  const harness = createSwitchableHarness();
  try {
    await run(harness);
  } finally {
    await harness.close();
  }
}

/**
 * Records an intake card through the HTTP seam (POST /api/receipts). The
 * form carries naming and intake note so the data-preservation assertions
 * have content to verify.
 *
 * @param harness The test harness.
 * @param projectName Name of the new project for the intake form.
 * @param quantity Batch size of the intake.
 * @returns The created receipt card.
 */
async function recordIntakeCard(harness: SwitchableHarness, projectName: string, quantity = 1): Promise<ReceiptCard> {
  const form = buildIntakeForm({
    projectName,
    mediaTypeId: seededDiskTypeId(harness.database),
    quantity,
    extraFields: { naming: 'Носители заказчика', intakeNote: 'Заметка поступления' },
  });
  const response = await harness.app.inject({ method: 'POST', url: '/api/receipts', payload: form });
  expect(response.statusCode).toBe(201);
  return response.json() as ReceiptCard;
}

/**
 * Reads the error code of an inject response.
 *
 * @param response The inject response carrying an error body.
 * @returns The stable machine code from body.error.code.
 */
function errorCodeOf(response: { json(): unknown }): string {
  return (response.json() as { error: { code: string } }).error.code;
}

describe('soft delete (DELETE /api/receipts/:id)', () => {
  it('soft-deletes a card and answers with the card and its delete stamp', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);
      const card = await recordIntakeCard(harness, 'Альфа', 2);

      const response = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });

      expect(response.statusCode).toBe(200);
      // The delete keeps every stored field and adds the delete stamp, so
      // admins see when and by whom the card was removed.
      const deleted = response.json() as AdminReceiptCard;
      expect(deleted).toEqual({ ...card, deletedAt: expect.any(String) });
      expect(Number.isNaN(Date.parse(deleted.deletedAt ?? ''))).toBe(false);
    });
  });

  it('hides the deleted card from participants (404 on read, absent from the list)', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);
      const card = await recordIntakeCard(harness, 'Бета');
      const deleteResponse = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });
      expect(deleteResponse.statusCode).toBe(200);

      harness.actAs(TEST_MEMBER);
      const readResponse = await harness.app.inject({ method: 'GET', url: `/api/receipts/${card.id}` });
      expect(readResponse.statusCode).toBe(404);
      expect(errorCodeOf(readResponse)).toBe('receipt_not_found');

      const listResponse = await harness.app.inject({ method: 'GET', url: '/api/receipts' });
      expect(listResponse.statusCode).toBe(200);
      const listedIds = (listResponse.json() as ReceiptListResponse).receipts.map((item) => item.id);
      expect(listedIds).not.toContain(card.id);
    });
  });

  it('keeps the deleted card visible to an administrator with its delete stamp', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);
      const card = await recordIntakeCard(harness, 'Гамма');
      const deleteResponse = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });
      expect(deleteResponse.statusCode).toBe(200);
      const deleted = deleteResponse.json() as AdminReceiptCard;

      const listResponse = await harness.app.inject({ method: 'GET', url: '/api/receipts' });
      expect(listResponse.statusCode).toBe(200);
      const listItem = (listResponse.json() as ReceiptListResponse).receipts.find((item) => item.id === card.id);
      expect(listItem).toBeDefined();
      expect(listItem!.deletedAt).toBe(deleted.deletedAt);

      const readResponse = await harness.app.inject({ method: 'GET', url: `/api/receipts/${card.id}` });
      expect(readResponse.statusCode).toBe(200);
      expect((readResponse.json() as ReceiptCard).id).toBe(card.id);
    });
  });

  it('records a «deleted» journal entry with author and time', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);
      const card = await recordIntakeCard(harness, 'Дельта');
      const deleteResponse = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });
      expect(deleteResponse.statusCode).toBe(200);
      const deleted = deleteResponse.json() as AdminReceiptCard;

      const journalResponse = await harness.app.inject({ method: 'GET', url: '/api/change-log' });
      expect(journalResponse.statusCode).toBe(200);
      const entries = journalResponse.json() as ChangeLogEntry[];
      const deletedEntry = entries.find((entry) => entry.action === 'deleted');
      expect(deletedEntry).toBeDefined();
      expect(deletedEntry).toMatchObject({
        receiptId: card.id,
        authorId: ADMINISTRATOR_MEMBER.telegramUserId,
        // The entry carries the same instant as the delete stamp.
        timestamp: deleted.deletedAt,
        field: null,
        oldValue: null,
        newValue: null,
      });
    });
  });

  it('excludes the deleted card from the «в наличии» counter until restored', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);
      const card = await recordIntakeCard(harness, 'Экватор');

      const counterBefore = async (): Promise<InStockCounter> => {
        const response = await harness.app.inject({ method: 'GET', url: '/api/receipts' });
        expect(response.statusCode).toBe(200);
        return (response.json() as ReceiptListResponse).counter;
      };

      expect((await counterBefore()).receiptsInStock).toBe(1);

      const deleteResponse = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });
      expect(deleteResponse.statusCode).toBe(200);
      expect((await counterBefore()).receiptsInStock).toBe(0);

      const restoreResponse = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/restore`,
      });
      expect(restoreResponse.statusCode).toBe(200);
      expect((await counterBefore()).receiptsInStock).toBe(1);
    });
  });

  it('answers 409 already_deleted when the card is already deleted', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);
      const card = await recordIntakeCard(harness, 'Жемчуг');
      const deleteResponse = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });
      expect(deleteResponse.statusCode).toBe(200);

      const secondDelete = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });
      expect(secondDelete.statusCode).toBe(409);
      expect(errorCodeOf(secondDelete)).toBe('already_deleted');

      // The rejected delete writes nothing: the journal still holds exactly
      // one «deleted» entry for the card.
      const journalResponse = await harness.app.inject({ method: 'GET', url: '/api/change-log' });
      const deletedEntries = (journalResponse.json() as ChangeLogEntry[]).filter(
        (entry) => entry.action === 'deleted',
      );
      expect(deletedEntries).toHaveLength(1);
    });
  });

  it('answers 404 receipt_not_found for an unknown card id', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);

      const response = await harness.app.inject({ method: 'DELETE', url: '/api/receipts/999' });

      expect(response.statusCode).toBe(404);
      expect(errorCodeOf(response)).toBe('receipt_not_found');
    });
  });

  it('rejects a participant with 403 forbidden', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);
      const card = await recordIntakeCard(harness, 'Зонт');

      harness.actAs(TEST_MEMBER);
      const response = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });

      expect(response.statusCode).toBe(403);
      expect(errorCodeOf(response)).toBe('forbidden');
    });
  });

  it('rejects an unauthenticated delete with 401', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(null);

      const response = await harness.app.inject({ method: 'DELETE', url: '/api/receipts/1' });

      expect(response.statusCode).toBe(401);
      expect(errorCodeOf(response)).toBe('unauthenticated');
    });
  });

  it('rejects a malformed card id with a validation error', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);

      const response = await harness.app.inject({ method: 'DELETE', url: '/api/receipts/not-a-number' });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
    });
  });
});

describe('restore (POST /api/receipts/:id/restore)', () => {
  it('returns a deleted card to the registry: delete → restore → card back for participants', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);
      const card = await recordIntakeCard(harness, 'Июнь', 3);

      const deleteResponse = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });
      expect(deleteResponse.statusCode).toBe(200);

      // While deleted, the participant registry does not carry the card.
      harness.actAs(TEST_MEMBER);
      const hiddenRead = await harness.app.inject({ method: 'GET', url: `/api/receipts/${card.id}` });
      expect(hiddenRead.statusCode).toBe(404);
      const hiddenList = await harness.app.inject({ method: 'GET', url: '/api/receipts' });
      expect((hiddenList.json() as ReceiptListResponse).receipts.map((item) => item.id)).not.toContain(card.id);

      harness.actAs(ADMINISTRATOR_MEMBER);
      const restoreResponse = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/restore`,
      });
      expect(restoreResponse.statusCode).toBe(200);
      // The soft delete never erased data: the restored card is the created
      // card, with the delete stamp cleared.
      expect(restoreResponse.json()).toEqual({ ...card, deletedAt: null });

      harness.actAs(TEST_MEMBER);
      const restoredRead = await harness.app.inject({ method: 'GET', url: `/api/receipts/${card.id}` });
      expect(restoredRead.statusCode).toBe(200);
      expect(restoredRead.json()).toEqual(card);
      const restoredList = await harness.app.inject({ method: 'GET', url: '/api/receipts' });
      const restoredItem = (restoredList.json() as ReceiptListResponse).receipts.find(
        (item) => item.id === card.id,
      );
      expect(restoredItem).toBeDefined();
      expect(restoredItem!.deletedAt).toBeNull();
    });
  });

  it('records a «restored» journal entry with author and time', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);
      const card = await recordIntakeCard(harness, 'Ключ');
      const deleteResponse = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });
      expect(deleteResponse.statusCode).toBe(200);

      const restoreResponse = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/restore`,
      });
      expect(restoreResponse.statusCode).toBe(200);

      const journalResponse = await harness.app.inject({ method: 'GET', url: '/api/change-log' });
      expect(journalResponse.statusCode).toBe(200);
      const entries = journalResponse.json() as ChangeLogEntry[];
      const restoredEntry = entries.find((entry) => entry.action === 'restored');
      expect(restoredEntry).toBeDefined();
      expect(restoredEntry).toMatchObject({
        receiptId: card.id,
        authorId: ADMINISTRATOR_MEMBER.telegramUserId,
        field: null,
        oldValue: null,
        newValue: null,
      });
      expect(Number.isNaN(Date.parse(restoredEntry!.timestamp))).toBe(false);
      // The journal only grows: the «deleted» entry survives the restore.
      expect(entries.some((entry) => entry.action === 'deleted')).toBe(true);
    });
  });

  it('answers 409 card_not_deleted when the card is not deleted', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);
      const card = await recordIntakeCard(harness, 'Ластик');

      const response = await harness.app.inject({ method: 'POST', url: `/api/receipts/${card.id}/restore` });

      expect(response.statusCode).toBe(409);
      expect(errorCodeOf(response)).toBe('card_not_deleted');

      // The rejected restore writes nothing: no «restored» entry exists.
      const journalResponse = await harness.app.inject({ method: 'GET', url: '/api/change-log' });
      const restoredEntries = (journalResponse.json() as ChangeLogEntry[]).filter(
        (entry) => entry.action === 'restored',
      );
      expect(restoredEntries).toHaveLength(0);
    });
  });

  it('answers 404 receipt_not_found for an unknown card id', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);

      const response = await harness.app.inject({ method: 'POST', url: '/api/receipts/999/restore' });

      expect(response.statusCode).toBe(404);
      expect(errorCodeOf(response)).toBe('receipt_not_found');
    });
  });

  it('rejects a participant with 403 forbidden', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);
      const card = await recordIntakeCard(harness, 'Мост');
      const deleteResponse = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });
      expect(deleteResponse.statusCode).toBe(200);

      harness.actAs(TEST_MEMBER);
      const response = await harness.app.inject({ method: 'POST', url: `/api/receipts/${card.id}/restore` });

      expect(response.statusCode).toBe(403);
      expect(errorCodeOf(response)).toBe('forbidden');
    });
  });

  it('rejects an unauthenticated restore with 401', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(null);

      const response = await harness.app.inject({ method: 'POST', url: '/api/receipts/1/restore' });

      expect(response.statusCode).toBe(401);
      expect(errorCodeOf(response)).toBe('unauthenticated');
    });
  });

  it('rejects a malformed card id with a validation error', async () => {
    await withSwitchableHarness(async (harness) => {
      harness.actAs(ADMINISTRATOR_MEMBER);

      const response = await harness.app.inject({ method: 'POST', url: '/api/receipts/not-a-number/restore' });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
    });
  });
});