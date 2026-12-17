/**
 * The «В наличии / Отдан заказчику» segment (tickets #41 and #43,
 * spec #19): the main screen's project list and the project screen's
 * card list.
 *
 * Statuses are derived from dates, never stored (docs/data-model.md):
 * the server has no segment filter by design, so the client derives
 * each card's state and reshapes the project list from it. The
 * derivations here are the server's own:
 *
 * - «в наличии» (GLOSSARY.md): an intake with an intake date and no
 *   handover date — the same condition getInStockCounter uses, so the
 *   segment and the pinned summary line never disagree;
 * - «отдан заказчику»: a card with a handover date. Own_media cards
 *   are born handed over (their handover is recorded as a one-off
 *   card), so they qualify their project for this segment only.
 *
 * A project qualifies for a segment when it has at least one card in
 * that state; projects without such a card are hidden from the segment
 * (the prototype's rule: «projects with zero cards in the current
 * segment are hidden from the list»). Soft-deleted cards never
 * qualify a project — they are hidden from participants and excluded
 * from the counter, so they must not leak into the segment either.
 */

import type { ProjectSummary, ReceiptListItem } from '../api/types.js';

/**
 * The segment values of the control. The visible labels are the
 * GLOSSARY.md terms «В наличии» / «Отдан заказчику» — the prototype's
 * «в работе / архив» vocabulary is forbidden (spec #19).
 */
export type SegmentValue = 'in-stock' | 'handed-over';

/** The «В наличии» segment value; the default of both screens' control. */
export const IN_STOCK_SEGMENT: SegmentValue = 'in-stock';

/** The «Отдан заказчику» segment value. */
export const HANDED_OVER_SEGMENT: SegmentValue = 'handed-over';

/**
 * Narrows an arbitrary control value to the two segment values.
 *
 * The segmented control only offers the two segment values, but its
 * onChange contract types the value as a plain string; any other string
 * falls back to the default segment so a future control value can never
 * reach the filters undefined.
 *
 * @param value The value the control reported.
 * @returns HANDED_OVER_SEGMENT for «handed-over», IN_STOCK_SEGMENT otherwise.
 */
export function toSegmentValue(value: string): SegmentValue {
  return value === HANDED_OVER_SEGMENT ? HANDED_OVER_SEGMENT : IN_STOCK_SEGMENT;
}

/**
 * The date fields the status derivations read: a card list item
 * (ReceiptListItem) or any other shape carrying the two business
 * dates — the admin card screen's detail read (issue #50,
 * ReceiptCardDetail) is the second source. Statuses are derived from
 * dates only (docs/data-model.md), so the derivations never need the
 * card's other fields.
 */
export interface ReceiptDateFields {
  /** Business date of the intake ('YYYY-MM-DD'); null for own_media. */
  readonly intakeDate: string | null;
  /** Business date of the handover ('YYYY-MM-DD'); null while «в наличии». */
  readonly handoverDate: string | null;
}

/**
 * Whether a card is «в наличии»: it has an intake date and no handover
 * date (the glossary definition; own_media cards are never in stock).
 *
 * @param receipt The card to classify — any shape carrying the two
 *   business dates (a list item or the card detail read).
 * @returns True when the card belongs to the «В наличии» segment.
 */
export function isReceiptInStock(receipt: ReceiptDateFields): boolean {
  return receipt.intakeDate !== null && receipt.handoverDate === null;
}

/**
 * Whether a card is «отдан заказчику»: it has a handover date. Own
 * media cards are born handed over, so they count here.
 *
 * @param receipt The card to classify — any shape carrying the two
 *   business dates (a list item or the card detail read).
 * @returns True when the card belongs to the «Отдан заказчику» segment.
 */
export function isReceiptHandedOver(receipt: ReceiptDateFields): boolean {
  return receipt.handoverDate !== null;
}

/**
 * Whether a card belongs to the given segment: «в наличии» or
 * «отдан заказчику», by the glossary derivations above.
 *
 * @param receipt The card to classify — any shape carrying the two
 *   business dates (a list item or the card detail read).
 * @param segment The selected segment value.
 * @returns True when the card belongs to the segment.
 */
export function isReceiptInSegment(receipt: ReceiptDateFields, segment: SegmentValue): boolean {
  return segment === 'in-stock' ? isReceiptInStock(receipt) : isReceiptHandedOver(receipt);
}

/**
 * Filters the project list down to the projects that qualify for the
 * current segment: those with at least one non-deleted card in the
 * segment's state.
 *
 * @param projects The project list (server order: name ASC).
 * @param receipts All visible cards (GET /api/receipts, newest first).
 * @param segment The selected segment value.
 * @returns The qualifying projects, keeping the server order.
 */
export function filterProjectsBySegment(
  projects: ProjectSummary[],
  receipts: ReceiptListItem[],
  segment: SegmentValue,
): ProjectSummary[] {
  const projectIdsQualifying = new Set<number>();
  for (const receipt of receipts) {
    if (receipt.deletedAt !== null) {
      continue; // Deleted cards qualify nothing (the counter excludes them too).
    }
    if (isReceiptInSegment(receipt, segment)) {
      projectIdsQualifying.add(receipt.projectId);
    }
  }
  return projects.filter((project) => projectIdsQualifying.has(project.id));
}

/**
 * Filters one project's card list down to the cards in the current
 * segment (ticket #43, story 14 — the segment works inside the
 * project too). The derivations are the same ones
 * filterProjectsBySegment applies project-wide; deleted cards never
 * show, matching the project-level rule and the counter.
 *
 * @param receipts The project's cards (GET /api/receipts?projectId=…,
 *   newest first).
 * @param segment The selected segment value.
 * @returns The cards in the segment, keeping the server order.
 */
export function filterReceiptsBySegment(
  receipts: ReceiptListItem[],
  segment: SegmentValue,
): ReceiptListItem[] {
  return receipts.filter((receipt) => {
    if (receipt.deletedAt !== null) {
      return false; // Deleted cards never show in any segment.
    }
    return isReceiptInSegment(receipt, segment);
  });
}