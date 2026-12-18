import { describe, expect, it } from 'vitest';
import type { ReceiptCardDetail } from '../../../api/types.js';
import { buildReceiptEditBody, initialReceiptEditDraft } from './receipt-edit-body.js';

/**
 * The correction body builder is the form's pure contract with the
 * server's PATCH /api/receipts/:id (issue #28): it turns the open
 * form draft into the JSON body, and it is the place the two server
 * limitations are reflected on the client —
 *
 * - dates are correctable but NOT clearable (server/src/routes/
 *   receipts.ts): an empty date field never goes into the body, so
 *   submitting an untouched or emptied date can never be rejected;
 * - an own-media card keeps intakeDate and naming empty (the server's
 *   shape guard answers 400 validation_failed): the builder never
 *   sends either field for an own-media card.
 *
 * Everything else follows the server's diff semantics: provided fields
 * equal to the stored values produce no journal rows, and an empty text
 * field clears (stores null).
 */

/** A fully filled intake card, the shape GET /api/receipts/:id answers. */
const INTAKE_CARD: ReceiptCardDetail = {
  id: 42,
  kind: 'intake',
  mediaTypeId: 1,
  quantity: 3,
  projectId: 7,
  naming: 'старое именование',
  intakeDate: '2026-12-17',
  intakeAuthorId: 100,
  intakeNote: 'старая заметка поступления',
  handoverDate: '2026-12-18',
  handoverAuthorId: 101,
  handoverNote: 'старая заметка отдачи',
  photoPath: 'photos/2026-12/card.jpg',
  createdAt: '2026-12-17T00:00:00.000Z',
  deletedAt: null,
  intakeAuthorName: 'Участник (@member)',
  handoverAuthorName: 'Участник (@member)',
};

/** An own-media card: born handed over, no intake date and no naming. */
const OWN_MEDIA_CARD: ReceiptCardDetail = {
  ...INTAKE_CARD,
  id: 43,
  kind: 'own_media',
  naming: null,
  intakeDate: null,
  intakeAuthorId: null,
  intakeNote: null,
  intakeAuthorName: null,
};

describe('initialReceiptEditDraft', () => {
  it('prefills every editable field from the card', () => {
    const draft = initialReceiptEditDraft(INTAKE_CARD);
    expect(draft).toEqual({
      mediaTypeId: '1',
      quantity: 3,
      projectId: '7',
      naming: 'старое именование',
      intakeDate: '2026-12-17',
      intakeNote: 'старая заметка поступления',
      handoverDate: '2026-12-18',
      handoverNote: 'старая заметка отдачи',
    });
  });

  it('maps a null date to the empty string — the field starts without a value', () => {
    const draft = initialReceiptEditDraft({ ...INTAKE_CARD, handoverDate: null });
    expect(draft.handoverDate).toBe('');
  });

  it('maps null text fields to the empty string', () => {
    const draft = initialReceiptEditDraft({ ...INTAKE_CARD, naming: null, handoverNote: null });
    expect(draft.naming).toBe('');
    expect(draft.handoverNote).toBe('');
  });

  it('keeps the own-media intake fields empty — they are not editable', () => {
    // The server's shape guard rejects a valued intakeDate or naming on
    // an own-media card, so the form never pre-fills nor edits them.
    const draft = initialReceiptEditDraft(OWN_MEDIA_CARD);
    expect(draft.intakeDate).toBe('');
    expect(draft.naming).toBe('');
  });
});

describe('buildReceiptEditBody', () => {
  it('carries every provided field, with the reference ids as numbers', () => {
    const draft = initialReceiptEditDraft(INTAKE_CARD);
    const body = buildReceiptEditBody(INTAKE_CARD, draft);
    expect(body).toEqual({
      mediaTypeId: 1,
      quantity: 3,
      projectId: 7,
      naming: 'старое именование',
      intakeDate: '2026-12-17',
      intakeNote: 'старая заметка поступления',
      handoverDate: '2026-12-18',
      handoverNote: 'старая заметка отдачи',
    });
  });

  it('sends an untouched date unchanged — the server diffs and writes no row', () => {
    // The draft keeps the card's date; the body carries the same value,
    // and the server's per-field diff produces no journal row for it.
    const body = buildReceiptEditBody(INTAKE_CARD, initialReceiptEditDraft(INTAKE_CARD));
    expect(body.intakeDate).toBe('2026-12-17');
    expect(body.handoverDate).toBe('2026-12-18');
  });

  it('never sends an empty date — dates are not clearable', () => {
    // A «в наличии» card starts with an empty handover date; leaving it
    // empty must not produce a date field in the body at all.
    const draft = initialReceiptEditDraft({ ...INTAKE_CARD, handoverDate: null });
    const body = buildReceiptEditBody({ ...INTAKE_CARD, handoverDate: null }, draft);
    expect('handoverDate' in body).toBe(false);
  });

  it('never sends an empty intake date of an intake card either', () => {
    // Defensive: the builder's rule is the field value, not the card kind.
    const body = buildReceiptEditBody(INTAKE_CARD, {
      ...initialReceiptEditDraft(INTAKE_CARD),
      intakeDate: '',
    });
    expect('intakeDate' in body).toBe(false);
  });

  it('never sends naming or intakeDate for an own-media card', () => {
    // The server's shape guard: both fields stay empty on own media.
    const draft = { ...initialReceiptEditDraft(OWN_MEDIA_CARD), naming: 'что-то', intakeDate: '2026-01-01' };
    const body = buildReceiptEditBody(OWN_MEDIA_CARD, draft);
    expect('naming' in body).toBe(false);
    expect('intakeDate' in body).toBe(false);
    // The other fields still travel.
    expect(body.mediaTypeId).toBe(1);
    expect(body.quantity).toBe(3);
  });

  it('sends an emptied text field as an empty string — the clear convention', () => {
    const body = buildReceiptEditBody(INTAKE_CARD, {
      ...initialReceiptEditDraft(INTAKE_CARD),
      naming: '',
      handoverNote: '',
    });
    expect(body.naming).toBe('');
    expect(body.handoverNote).toBe('');
  });
});