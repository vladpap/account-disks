/**
 * Display lines of one card row in the admin registry (issue #49,
 * spec #20).
 *
 * The registry renders dense rows (the Astryx rule: rows, not
 * Card-wrapped lists), so this pure seam assembles the display lines
 * of a card from the card plus its server-side joins — the project
 * name (GET /api/projects) and the media type name (GET
 * /api/media-types). Wording follows the GLOSSARY.md terms and the
 * mini-app's card-row conventions (format/receipt-card.ts): the label
 * is the именование when the card has one, otherwise «<тип> ·
 * <количество> шт.»; the meta line carries the project, the type and
 * quantity, both business dates, and the author. Every business date
 * rides through formatBusinessDate — the single pure seam where a
 * business date becomes display text (format/business-date.ts).
 *
 * The admin-specific piece is the deletion marker: this registry is
 * the only place where deleted cards are visible at all (and only to
 * administrators — the role gate is server-side), so a deleted card
 * stays in the list and is marked with DELETED_MARKER_LABEL instead
 * of being hidden.
 */

import type { ReceiptListItem } from '../../api/types.js';
import { formatBusinessDate } from '../../format/business-date.js';

/**
 * The marker the screen shows on a deleted card's row (GLOSSARY.md
 * terminology: «удалён»). A constant so the wording is pinned by the
 * module's tests instead of scattered through the screen.
 */
export const DELETED_MARKER_LABEL = 'Удалён';

/** The display lines of one admin registry row. */
export interface AdminReceiptRowView {
  /**
   * The label line: the именование when the card has one, otherwise
   * «<тип> · <количество> шт.» (the mini-app's card-row rule).
   */
  readonly labelLine: string;
  /**
   * The meta line: «<проект> · <тип> · <количество> шт. · поступление:
   * <дата|—> · отдача: <дата|—> · автор: <имя>». The em dash stands for
   * a missing date: an own_media card has no intake, an in-stock card
   * has no handover.
   */
  readonly metaLine: string;
  /** Whether the card is soft-deleted (deletedAt set) — the screen marks it. */
  readonly isDeleted: boolean;
}

/** The server-side joins a card row needs to display its project and type. */
export interface AdminReceiptRowContext {
  /** The card's project name (joined from GET /api/projects by projectId). */
  readonly projectName: string;
  /** The card's media type name (joined from GET /api/media-types by mediaTypeId). */
  readonly mediaTypeName: string;
}

/** The placeholder for a business date the card does not have. */
const MISSING_DATE_PLACEHOLDER = '—';

/**
 * Builds the display lines of one admin registry row.
 *
 * @param receipt The card row from GET /api/receipts (deleted cards
 *   included — administrators see them with deletedAt set).
 * @param context The project name and media type name joined by id.
 * @returns The label line, the meta line, and the deletion flag.
 * @throws RangeError When a business date is not a valid calendar date
 *   (formatBusinessDate rejects it — a server contract breach; the
 *   screens surface contract breaches as exceptions, not silent text).
 */
export function buildAdminReceiptRowView(
  receipt: ReceiptListItem,
  context: AdminReceiptRowContext,
): AdminReceiptRowView {
  const typeAndQuantity = `${context.mediaTypeName} · ${receipt.quantity} шт.`;
  const intakeDateText =
    receipt.intakeDate === null ? MISSING_DATE_PLACEHOLDER : formatBusinessDate(receipt.intakeDate);
  const handoverDateText =
    receipt.handoverDate === null
      ? MISSING_DATE_PLACEHOLDER
      : formatBusinessDate(receipt.handoverDate);

  return {
    labelLine: receipt.naming ?? typeAndQuantity,
    metaLine: [
      context.projectName,
      typeAndQuantity,
      `поступление: ${intakeDateText}`,
      `отдача: ${handoverDateText}`,
      `автор: ${receipt.authorName}`,
    ].join(' · '),
    isDeleted: receipt.deletedAt !== null,
  };
}