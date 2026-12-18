import { describe, expect, it } from 'vitest';
import type { ChangeLogEntry } from '../src/domain/change-log.js';
import type { AdminReceiptCard } from '../src/domain/receipts-admin.js';
import type { InStockCounter, ReceiptCard } from '../src/domain/receipts.js';
import type { ReceiptListResponse } from '../src/routes/receipts.js';
import { errorCodeOf } from './support/error-body.js';
import { recordIntakeCard } from './support/fixtures.js';
import { ADMINISTRATOR_MEMBER, TEST_MEMBER, withHarness, type TestHarness } from './support/harness.js';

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
 * database in turn, so the tests switch the acting member mid-test with
 * the shared harness's setMember (both members are seeded via
 * switchableMembers).
 */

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
async function recordCardWithNotes(harness: TestHarness, projectName: string, quantity = 1): Promise<ReceiptCard> {
  return recordIntakeCard(harness, {
    projectName,
    quantity,
    extraFields: { naming: 'Носители заказчика', intakeNote: 'Заметка поступления' },
  });
}

describe('soft delete (DELETE /api/receipts/:id)', () => {
  it('soft-deletes a card and answers with the card and its delete stamp', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);
      const card = await recordCardWithNotes(harness, 'Альфа', 2);

      const response = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });

      expect(response.statusCode).toBe(200);
      // The delete keeps every stored field and adds the delete stamp, so
      // admins see when and by whom the card was removed.
      const deleted = response.json() as AdminReceiptCard;
      expect(deleted).toEqual({ ...card, deletedAt: expect.any(String) });
      expect(Number.isNaN(Date.parse(deleted.deletedAt ?? ''))).toBe(false);
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('hides the deleted card from participants (404 on read, absent from the list)', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);
      const card = await recordCardWithNotes(harness, 'Бета');
      const deleteResponse = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });
      expect(deleteResponse.statusCode).toBe(200);

      harness.setMember(TEST_MEMBER);
      const readResponse = await harness.app.inject({ method: 'GET', url: `/api/receipts/${card.id}` });
      expect(readResponse.statusCode).toBe(404);
      expect(errorCodeOf(readResponse)).toBe('receipt_not_found');

      const listResponse = await harness.app.inject({ method: 'GET', url: '/api/receipts' });
      expect(listResponse.statusCode).toBe(200);
      const listedIds = (listResponse.json() as ReceiptListResponse).receipts.map((item) => item.id);
      expect(listedIds).not.toContain(card.id);
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('keeps the deleted card visible to an administrator with its delete stamp', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);
      const card = await recordCardWithNotes(harness, 'Гамма');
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
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('records a «deleted» journal entry with author and time', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);
      const card = await recordCardWithNotes(harness, 'Дельта');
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
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('excludes the deleted card from the «в наличии» counter until restored', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);
      const card = await recordCardWithNotes(harness, 'Экватор');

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
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('answers 409 already_deleted when the card is already deleted', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);
      const card = await recordCardWithNotes(harness, 'Жемчуг');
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
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('answers 404 receipt_not_found for an unknown card id', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);

      const response = await harness.app.inject({ method: 'DELETE', url: '/api/receipts/999' });

      expect(response.statusCode).toBe(404);
      expect(errorCodeOf(response)).toBe('receipt_not_found');
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('rejects a participant with 403 forbidden', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);
      const card = await recordCardWithNotes(harness, 'Зонт');

      harness.setMember(TEST_MEMBER);
      const response = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });

      expect(response.statusCode).toBe(403);
      expect(errorCodeOf(response)).toBe('forbidden');
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('rejects an unauthenticated delete with 401', async () => {
    await withHarness(async (harness) => {
      harness.setMember(null);

      const response = await harness.app.inject({ method: 'DELETE', url: '/api/receipts/1' });

      expect(response.statusCode).toBe(401);
      expect(errorCodeOf(response)).toBe('unauthenticated');
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('rejects a malformed card id with a validation error', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);

      const response = await harness.app.inject({ method: 'DELETE', url: '/api/receipts/not-a-number' });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });
});

describe('restore (POST /api/receipts/:id/restore)', () => {
  it('returns a deleted card to the registry: delete → restore → card back for participants', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);
      const card = await recordCardWithNotes(harness, 'Июнь', 3);

      const deleteResponse = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });
      expect(deleteResponse.statusCode).toBe(200);

      // While deleted, the participant registry does not carry the card.
      harness.setMember(TEST_MEMBER);
      const hiddenRead = await harness.app.inject({ method: 'GET', url: `/api/receipts/${card.id}` });
      expect(hiddenRead.statusCode).toBe(404);
      const hiddenList = await harness.app.inject({ method: 'GET', url: '/api/receipts' });
      expect((hiddenList.json() as ReceiptListResponse).receipts.map((item) => item.id)).not.toContain(card.id);

      harness.setMember(ADMINISTRATOR_MEMBER);
      const restoreResponse = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/restore`,
      });
      expect(restoreResponse.statusCode).toBe(200);
      // The soft delete never erased data: the restored card is the created
      // card, with the delete stamp cleared.
      expect(restoreResponse.json()).toEqual({ ...card, deletedAt: null });

      harness.setMember(TEST_MEMBER);
      const restoredRead = await harness.app.inject({ method: 'GET', url: `/api/receipts/${card.id}` });
      expect(restoredRead.statusCode).toBe(200);
      // The card fields are the created card's; the detail read carries
      // the issue #50 extension (deletedAt + author names) on top, so
      // the comparison pins the card body, not the extension.
      expect(restoredRead.json()).toMatchObject(card);
      const restoredList = await harness.app.inject({ method: 'GET', url: '/api/receipts' });
      const restoredItem = (restoredList.json() as ReceiptListResponse).receipts.find(
        (item) => item.id === card.id,
      );
      expect(restoredItem).toBeDefined();
      expect(restoredItem!.deletedAt).toBeNull();
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('records a «restored» journal entry with author and time', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);
      const card = await recordCardWithNotes(harness, 'Ключ');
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
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('answers 409 card_not_deleted when the card is not deleted', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);
      const card = await recordCardWithNotes(harness, 'Ластик');

      const response = await harness.app.inject({ method: 'POST', url: `/api/receipts/${card.id}/restore` });

      expect(response.statusCode).toBe(409);
      expect(errorCodeOf(response)).toBe('card_not_deleted');

      // The rejected restore writes nothing: no «restored» entry exists.
      const journalResponse = await harness.app.inject({ method: 'GET', url: '/api/change-log' });
      const restoredEntries = (journalResponse.json() as ChangeLogEntry[]).filter(
        (entry) => entry.action === 'restored',
      );
      expect(restoredEntries).toHaveLength(0);
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('answers 404 receipt_not_found for an unknown card id', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);

      const response = await harness.app.inject({ method: 'POST', url: '/api/receipts/999/restore' });

      expect(response.statusCode).toBe(404);
      expect(errorCodeOf(response)).toBe('receipt_not_found');
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('rejects a participant with 403 forbidden', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);
      const card = await recordCardWithNotes(harness, 'Мост');
      const deleteResponse = await harness.app.inject({ method: 'DELETE', url: `/api/receipts/${card.id}` });
      expect(deleteResponse.statusCode).toBe(200);

      harness.setMember(TEST_MEMBER);
      const response = await harness.app.inject({ method: 'POST', url: `/api/receipts/${card.id}/restore` });

      expect(response.statusCode).toBe(403);
      expect(errorCodeOf(response)).toBe('forbidden');
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('rejects an unauthenticated restore with 401', async () => {
    await withHarness(async (harness) => {
      harness.setMember(null);

      const response = await harness.app.inject({ method: 'POST', url: '/api/receipts/1/restore' });

      expect(response.statusCode).toBe(401);
      expect(errorCodeOf(response)).toBe('unauthenticated');
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('rejects a malformed card id with a validation error', async () => {
    await withHarness(async (harness) => {
      harness.setMember(ADMINISTRATOR_MEMBER);

      const response = await harness.app.inject({ method: 'POST', url: '/api/receipts/not-a-number/restore' });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });
});