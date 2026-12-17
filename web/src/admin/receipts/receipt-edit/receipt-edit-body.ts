import type { ReceiptCardDetail } from '../../../api/types.js';

/**
 * The correction draft and the PATCH body builder of the admin card
 * correction (issue #51, spec #20).
 *
 * The draft is the form's editable state, pre-filled from the card so
 * an untouched save reproduces the card exactly — the server's per-field
 * diff (issue #28) then writes no journal row. The builder turns the
 * draft into the JSON body of PATCH /api/receipts/:id and is the place
 * the two server limitations are reflected on the client:
 *
 * - dates are correctable but NOT clearable (documented in
 *   server/src/routes/receipts.ts): an empty date field never enters
 *   the body, so no submission can offer the server an empty date it
 *   would reject; a date the admin leaves alone travels unchanged and
 *   produces no row;
 * - an own-media card keeps intakeDate and naming empty (the server's
 *   shape guard answers 400 validation_failed for a valued one): the
 *   builder never sends either field for an own-media card, and the
 *   form hides both fields for it.
 *
 * Text fields follow the server's clear convention: an emptied field
 * travels as an empty string and the server stores null.
 */

/** The editable fields of the correction form, as the form holds them. */
export interface ReceiptEditDraft {
  /** Selected media type id (Selector value); '' while nothing is picked. */
  readonly mediaTypeId: string;
  /** Quantity of носители; the NumberInput always commits a number. */
  readonly quantity: number;
  /** Selected project id (Selector value); '' while nothing is picked. */
  readonly projectId: string;
  /** Именование; never edited for an own-media card (server shape guard). */
  readonly naming: string;
  /** Дата поступления as 'YYYY-MM-DD'; '' means «no value» (never sent). */
  readonly intakeDate: string;
  /** Заметка поступления; an empty string clears the field on the server. */
  readonly intakeNote: string;
  /** Дата отдачи as 'YYYY-MM-DD'; '' means «no value» (never sent). */
  readonly handoverDate: string;
  /** Заметка отдачи; an empty string clears the field on the server. */
  readonly handoverNote: string;
}

/**
 * The JSON body of PATCH /api/receipts/:id; mirrors the server's
 * receiptEditBodySchema (server/src/routes/receipts.ts). Optional keys
 * are the fields the correction leaves out entirely — absent dates
 * (not clearable) and the own-media guard's intake fields.
 */
export interface ReceiptEditBody {
  readonly mediaTypeId?: number;
  readonly quantity?: number;
  readonly projectId?: number;
  readonly naming?: string;
  readonly intakeDate?: string;
  readonly intakeNote?: string;
  readonly handoverDate?: string;
  readonly handoverNote?: string;
}

/**
 * Builds the correction draft that pre-fills the form from a card.
 *
 * Null text fields and the null handover date of a «в наличии» card
 * start as the empty string; an own-media card's intake fields (always
 * null) stay empty, matching the fields the form hides for it.
 *
 * @param card The card detail from GET /api/receipts/:id.
 * @returns The draft the correction form opens with.
 */
export function initialReceiptEditDraft(card: ReceiptCardDetail): ReceiptEditDraft {
  return {
    mediaTypeId: String(card.mediaTypeId),
    quantity: card.quantity,
    projectId: String(card.projectId),
    naming: card.naming ?? '',
    intakeDate: card.intakeDate ?? '',
    intakeNote: card.intakeNote ?? '',
    handoverDate: card.handoverDate ?? '',
    handoverNote: card.handoverNote ?? '',
  };
}

/**
 * Builds the PATCH body from the open form's draft.
 *
 * Rules (see the module docstring): reference ids travel as numbers
 * when picked; an empty date never enters the body (dates are not
 * clearable); an own-media card never sends naming or intakeDate (the
 * server's shape guard); text fields travel as-is, an emptied one as
 * an empty string (the clear convention). Unchanged values are safe to
 * send: the server's per-field diff writes no journal row for them.
 *
 * @param card The card being corrected (its kind drives the own-media rule).
 * @param draft The form's current draft.
 * @returns The JSON body of PATCH /api/receipts/:id.
 */
export function buildReceiptEditBody(card: ReceiptCardDetail, draft: ReceiptEditDraft): ReceiptEditBody {
  // The own-media shape guard (docs/data-model.md): intakeDate and
  // naming stay empty for «свои носители», so neither field travels.
  const intakeFields =
    card.kind === 'own_media'
      ? {}
      : {
          naming: draft.naming,
          ...(draft.intakeDate !== '' && { intakeDate: draft.intakeDate }),
        };

  return {
    ...(draft.mediaTypeId !== '' && { mediaTypeId: Number(draft.mediaTypeId) }),
    // The quantity field cannot be emptied (no clear affordance), so it
    // always travels; the client schema mirror guards its range.
    quantity: draft.quantity,
    ...(draft.projectId !== '' && { projectId: Number(draft.projectId) }),
    ...intakeFields,
    intakeNote: draft.intakeNote,
    ...(draft.handoverDate !== '' && { handoverDate: draft.handoverDate }),
    handoverNote: draft.handoverNote,
  };
}