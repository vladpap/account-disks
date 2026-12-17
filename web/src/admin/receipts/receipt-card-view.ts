/**
 * Display lines of the admin card screen (issue #50, spec #20).
 *
 * The card screen shows every field of one card — photo, media type,
 * quantity, project, именование, both notes, both dates with their
 * authors, the date-derived status, and the deletion marker. This pure
 * seam assembles those display lines from the detail answer
 * (GET /api/receipts/:id, ReceiptCardDetail) plus the two справочник
 * names the screen joined (GET /api/projects, GET /api/media-types),
 * so the wording stays a unit-tested seam instead of living inside the
 * component.
 *
 * Wording rules (GLOSSARY.md): the status is the glossary term
 * «В наличии» / «Отдан заказчику» derived from the dates through the
 * shared project-segments derivations — the same rule the mini app's
 * segment control uses, so the card screen and the registry never
 * disagree about a card's state; every business date rides through
 * formatBusinessDate (the single pure seam where a business date
 * becomes display text); a field the card does not have shows the
 * em-dash placeholder, the same convention the registry rows use
 * (receipt-registry-rows.ts).
 *
 * Values outside the server's contracts (an invalid business date, a
 * card from which no status can be derived) are contract breaches the
 * server cannot produce; surfacing them as exceptions is more honest
 * than silently rendering broken rows (the same stance as
 * formatBusinessDate and journal-format.ts).
 */

import type { ReceiptCardDetail } from '../../api/types.js';
import { formatBusinessDate } from '../../format/business-date.js';
import { isReceiptHandedOver, isReceiptInStock } from '../../screens/project-segments.js';

/**
 * The placeholder for a field the card does not have: own media has no
 * intake, an in-stock card has no handover, a card without именование
 * or note shows the dash instead of an empty row. The same convention
 * as the registry rows' missing dates (receipt-registry-rows.ts).
 */
export const MISSING_FIELD_PLACEHOLDER = '—';

/**
 * The status labels, the GLOSSARY.md terms «В наличии» / «Отдан
 * заказчику» (the segment control's visible labels; «на складе» and
 * «продан» are forbidden vocabulary).
 */
export const IN_STOCK_STATUS_LABEL = 'В наличии';
export const HANDED_OVER_STATUS_LABEL = 'Отдан заказчику';

/** The справочник names a card field needs to display its project and type. */
export interface ReceiptCardJoinNames {
  /** The card's project name (joined from GET /api/projects by projectId). */
  readonly projectName: string;
  /** The card's media type name (joined from GET /api/media-types by mediaTypeId). */
  readonly mediaTypeName: string;
}

/** The display lines of the admin card screen's fields. */
export interface ReceiptCardDetailView {
  /**
   * The screen title: the именование when the card has one, otherwise
   * «<тип> · <количество> шт.» (the mini-app's card-row rule — the
   * registry row's label line, receipt-registry-rows.ts).
   */
  readonly titleLine: string;
  /**
   * The date-derived status: «В наличии» or «Отдан заказчику» — the
   * glossary terms, derived through the shared project-segments
   * derivations (never stored, decision: statuses are derived).
   */
  readonly statusLabel: string;
  /** The media type name (join with GET /api/media-types). */
  readonly typeLine: string;
  /** «<количество> шт.» */
  readonly quantityLine: string;
  /** The project name (join with GET /api/projects). */
  readonly projectLine: string;
  /** The именование, or the placeholder when the card has none. */
  readonly namingLine: string;
  /** The «заметка поступления», or the placeholder. */
  readonly intakeNoteLine: string;
  /** The intake business date as display text, or the placeholder (own media). */
  readonly intakeDateLine: string;
  /** The intake author's display name, or the placeholder (own media). */
  readonly intakeAuthorLine: string;
  /** The handover business date as display text, or the placeholder (в наличии). */
  readonly handoverDateLine: string;
  /** The handover author's display name, or the placeholder (в наличии). */
  readonly handoverAuthorLine: string;
  /** The «заметка отдачи», or the placeholder. */
  readonly handoverNoteLine: string;
  /** Whether the card is soft-deleted (deletedAt set) — the screen marks it. */
  readonly isDeleted: boolean;
}

/**
 * Derives the status label from the card's dates.
 *
 * @param card The detail answer of GET /api/receipts/:id.
 * @returns «В наличии» or «Отдан заказчику» (the GLOSSARY terms).
 * @throws RangeError When neither date is set — a contract breach: an
 *   intake always carries an intake date, own media always a handover
 *   date, so no card can legitimately lack both.
 */
function deriveStatusLabel(card: ReceiptCardDetail): string {
  if (isReceiptInStock(card)) {
    return IN_STOCK_STATUS_LABEL;
  }
  if (isReceiptHandedOver(card)) {
    return HANDED_OVER_STATUS_LABEL;
  }
  throw new RangeError(
    `Receipt ${card.id} carries neither an intake nor a handover date — no status can be derived`,
  );
}

/**
 * Builds the display lines of one card.
 *
 * @param card The detail answer of GET /api/receipts/:id (deleted cards
 *   included — administrators see them with deletedAt set).
 * @param joins The project name and media type name joined by id.
 * @returns The title line, the status, the field lines, and the
 *   deletion flag.
 * @throws RangeError When a business date is not a valid calendar date,
 *   or no status can be derived from the dates (server contract
 *   breaches; see deriveStatusLabel).
 */
export function buildReceiptCardDetailView(
  card: ReceiptCardDetail,
  joins: ReceiptCardJoinNames,
): ReceiptCardDetailView {
  const typeAndQuantity = `${joins.mediaTypeName} · ${card.quantity} шт.`;
  return {
    titleLine: card.naming ?? typeAndQuantity,
    statusLabel: deriveStatusLabel(card),
    typeLine: joins.mediaTypeName,
    quantityLine: `${card.quantity} шт.`,
    projectLine: joins.projectName,
    namingLine: card.naming ?? MISSING_FIELD_PLACEHOLDER,
    intakeNoteLine: card.intakeNote ?? MISSING_FIELD_PLACEHOLDER,
    intakeDateLine:
      card.intakeDate === null ? MISSING_FIELD_PLACEHOLDER : formatBusinessDate(card.intakeDate),
    intakeAuthorLine: card.intakeAuthorName ?? MISSING_FIELD_PLACEHOLDER,
    handoverDateLine:
      card.handoverDate === null ? MISSING_FIELD_PLACEHOLDER : formatBusinessDate(card.handoverDate),
    handoverAuthorLine: card.handoverAuthorName ?? MISSING_FIELD_PLACEHOLDER,
    handoverNoteLine: card.handoverNote ?? MISSING_FIELD_PLACEHOLDER,
    isDeleted: card.deletedAt !== null,
  };
}