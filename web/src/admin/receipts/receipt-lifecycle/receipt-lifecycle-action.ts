/**
 * Which card-lifecycle action the card screen offers (issue #52,
 * spec #20, stories 7–8).
 *
 * The card screen renders exactly one lifecycle action per card, and
 * the soft-delete stamp of the detail answer (ReceiptCardDetail
 * .deletedAt, web/src/api/types.ts) decides which: a live card offers
 * «Удалить» (soft delete, confirmed by a dialog — deletion possible
 * but not accidental), a deleted card offers «Восстановить» (back to
 * the registry). The server re-guards every request (409
 * already_deleted / card_not_deleted, server/src/domain/receipts-admin.ts),
 * so this helper only drives what the UI offers; a stale screen meets
 * the server's answer as human text through the failure copy
 * (receipt-lifecycle-errors.ts).
 */

/** The lifecycle action a live (non-deleted) card offers. */
export type ReceiptLifecycleAction = 'delete' | 'restore';

/**
 * Resolves the lifecycle action a card offers from its delete stamp.
 *
 * @param deletedAt The soft-delete stamp of the detail answer: null for
 *   a live card, the UTC ISO 8601 stamp for a deleted one.
 * @returns 'delete' for a live card (the card offers soft delete),
 *   'restore' for a deleted card (the card returns to the registry).
 */
export function resolveReceiptLifecycleAction(deletedAt: string | null): ReceiptLifecycleAction {
  return deletedAt === null ? 'delete' : 'restore';
}