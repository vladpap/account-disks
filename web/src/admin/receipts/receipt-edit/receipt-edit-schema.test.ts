import { describe, expect, it } from 'vitest';
import { receiptEditBodySchema } from './receipt-edit-schema.js';

/**
 * The client correction-body schema mirrors the server's
 * receiptEditBodySchema (server/src/routes/receipts.ts, issue #28):
 * the server stays the source of truth (spec #20, Implementation
 * Decisions), the client copy is a UX duplication that catches a
 * malformed body before the JSON PATCH goes out (the #45/#46/#54
 * pattern).
 *
 * The contract the server tests pin (server/test/receipts-edit.test.ts)
 * is mirrored here: strict body (kind and every other non-editable key
 * rejected), at least one field required, ids and quantity coerced
 * integers ≥ 1, business dates as ISO 'YYYY-MM-DD' strings, text
 * fields clearable with an empty string.
 */

/** A correction carrying every correctable field of a card. */
const FULL_CORRECTION = {
  mediaTypeId: 2,
  quantity: 5,
  projectId: 3,
  naming: 'именование заказчика',
  intakeDate: '2026-01-15',
  intakeNote: 'принято со съёмочной площадки',
  handoverDate: '2026-02-01',
  handoverNote: 'частичная отдача',
};

describe('receiptEditBodySchema (client mirror)', () => {
  it('accepts a correction with every correctable field', () => {
    const result = receiptEditBodySchema.safeParse(FULL_CORRECTION);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual(FULL_CORRECTION);
    }
  });

  it('accepts a single-field correction', () => {
    const result = receiptEditBodySchema.safeParse({ quantity: 7 });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ quantity: 7 });
    }
  });

  it('rejects an empty correction — at least one field is required', () => {
    // The server's refine carries no field path; the mirror keeps the rule.
    const result = receiptEditBodySchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it('rejects a quantity below 1', () => {
    const result = receiptEditBodySchema.safeParse({ quantity: 0 });
    expect(result.success).toBe(false);
    const issue = result.success === false ? result.error.issues[0] : undefined;
    expect(issue?.path).toEqual(['quantity']);
  });

  it('rejects a fractional quantity', () => {
    const result = receiptEditBodySchema.safeParse({ quantity: 2.5 });
    expect(result.success).toBe(false);
  });

  it('rejects a reference id below 1', () => {
    expect(receiptEditBodySchema.safeParse({ mediaTypeId: 0 }).success).toBe(false);
    expect(receiptEditBodySchema.safeParse({ projectId: 0 }).success).toBe(false);
  });

  it('rejects a malformed business date', () => {
    // The exact shape the server test feeds (receipts-edit.test.ts).
    const result = receiptEditBodySchema.safeParse({ intakeDate: '15.01.2026' });
    expect(result.success).toBe(false);
  });

  it('rejects a date field provided as null — dates are correctable, not clearable', () => {
    // The server's documented limitation (server/src/routes/receipts.ts):
    // a provided date always stores a value; null never reaches it.
    expect(receiptEditBodySchema.safeParse({ intakeDate: null }).success).toBe(false);
    expect(receiptEditBodySchema.safeParse({ handoverDate: null }).success).toBe(false);
  });

  it('rejects a non-editable field — the body is strict', () => {
    // kind is immutable after creation; so is every other non-editable key.
    expect(receiptEditBodySchema.safeParse({ kind: 'own_media' }).success).toBe(false);
    expect(receiptEditBodySchema.safeParse({ photoPath: 'photos/2026-12/other.jpg' }).success).toBe(false);
    expect(receiptEditBodySchema.safeParse({ deletedAt: '2026-12-17T00:00:00.000Z' }).success).toBe(false);
  });

  it('coerces string ids and quantity like the server does', () => {
    const result = receiptEditBodySchema.safeParse({
      mediaTypeId: '2',
      quantity: '3',
      projectId: '4',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.mediaTypeId).toBe(2);
      expect(result.data.quantity).toBe(3);
      expect(result.data.projectId).toBe(4);
    }
  });

  it('accepts an empty text field — the clear convention', () => {
    // The server stores an empty (or whitespace-only) text field as null.
    expect(receiptEditBodySchema.safeParse({ naming: '' }).success).toBe(true);
    expect(receiptEditBodySchema.safeParse({ handoverNote: '   ' }).success).toBe(true);
  });
});