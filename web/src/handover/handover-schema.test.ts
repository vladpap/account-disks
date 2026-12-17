import { describe, expect, it } from 'vitest';
import { handoverBodySchema } from './handover-schema.js';

/**
 * Story 21–23 (issue #44): the handover sheet submits
 * POST /api/receipts/:id/handover with a JSON body whose only field is
 * the optional заметка отдачи. The server's handoverBodySchema
 * (server/src/routes/receipts.ts) is the source of truth — validation
 * stays on the server (spec #19, Implementation Decisions); this client
 * mirror catches mistakes before the request goes out and is a UX
 * duplication only (issue #45/#46 pattern).
 *
 * The handover body is deliberately tiny: the date and the author are
 * server-set and never sent (story 23), the quantity never changes even
 * for a partial handover (решение #7) — so the schema has exactly one
 * optional string field and nothing else.
 */

describe('handoverBodySchema', () => {
  it('accepts an empty body: the note is the only optional input', () => {
    const result = handoverBodySchema.safeParse({});
    expect(result.success).toBe(true);
  });

  it('accepts a заметка отдачи string', () => {
    const result = handoverBodySchema.safeParse({ handoverNote: 'Отдано со склада' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.handoverNote).toBe('Отдано со склада');
    }
  });

  it('accepts an empty string note: the server stores it as null', () => {
    // The server convention: absent/empty/whitespace-only text stores as
    // null (optionalTextToNullable), so an empty note is a valid body.
    const result = handoverBodySchema.safeParse({ handoverNote: '' });
    expect(result.success).toBe(true);
  });

  it('rejects a non-string note: the field is a plain string', () => {
    const result = handoverBodySchema.safeParse({ handoverNote: 42 });
    expect(result.success).toBe(false);
  });

  it('ignores unknown fields like the server route does', () => {
    // Unknown fields are ignored on every route except the strict
    // admin-edit body (spec #19), so a stale client field never breaks
    // the submission.
    const result = handoverBodySchema.safeParse({
      handoverNote: 'ok',
      handoverDate: '2026-12-17',
      someFutureField: true,
    });
    expect(result.success).toBe(true);
  });
});