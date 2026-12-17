import { describe, expect, it } from 'vitest';
import { resolveReceiptLifecycleAction } from './receipt-lifecycle-action.js';

/**
 * Ticket #52 (spec #20): the card screen offers exactly one lifecycle
 * action per card, decided by the soft-delete stamp of the detail
 * answer — a live card (deletedAt null) offers «Удалить», a deleted
 * card (a deletedAt stamp) offers «Восстановить». This pure helper is
 * the seam the action component renders through; the server's own
 * guards (409 already_deleted / card_not_deleted) are covered by
 * server/test/receipts-soft-delete.test.ts and are not duplicated here.
 */

describe('resolveReceiptLifecycleAction', () => {
  it('offers the delete action for a live card (no deletedAt stamp)', () => {
    expect(resolveReceiptLifecycleAction(null)).toBe('delete');
  });

  it('offers the restore action for a deleted card (deletedAt stamp present)', () => {
    // The stamp is the UTC ISO 8601 string the server writes on delete;
    // its exact value does not matter, only that it is non-null.
    expect(resolveReceiptLifecycleAction('2026-12-18T01:00:00.000Z')).toBe('restore');
  });
});