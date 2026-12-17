/**
 * Display lines of one receipt card on the project screen
 * (ticket #43, spec #19 story 12).
 *
 * A card row must keep the data in front of the participant without
 * extra transitions: photo, media type name, quantity, intake date,
 * author, именование, заметка поступления, and — for handed-over cards
 * — заметка отдачи. This pure seam assembles those lines from a card
 * plus its media type name (the client-side join with
 * GET /api/media-types), so the wording stays testable and every
 * business date rides through formatBusinessDate — the same pure
 * function the main screen uses (ticket #43 acceptance criterion).
 *
 * Wording rules (GLOSSARY.md): the note lines use the glossary terms
 * verbatim («Заметка поступления», «Заметка отдачи»); the handover is
 * phrased «отдан <дата>» («Отдача», never «продажа»/«отгрузка»); the
 * forbidden prototype vocabulary («приём», «примечание», «в работе /
 * архив») never appears.
 */

import type { ReceiptListItem } from '../api/types.js';
import { formatBusinessDate } from './business-date.js';

/** The display lines of one card row. */
export interface ReceiptCardView {
  /**
   * The title line: the именование when the card has one, otherwise
   * «<тип> · <количество> шт.» (a card without именование is
   * identified by what it is and how many).
   */
  readonly titleLine: string;
  /**
   * The meta line: the type and quantity (only when the title is the
   * именование, so nothing repeats), the intake date, the author, and
   * — for handed-over cards — «отдан <дата>».
   */
  readonly metaLine: string;
  /** «Заметка поступления: …», or null when the card has no such note. */
  readonly intakeNoteLine: string | null;
  /** «Заметка отдачи: …», or null when the card has no such note. */
  readonly handoverNoteLine: string | null;
}

/**
 * Builds the display lines of one card.
 *
 * @param receipt The card row from GET /api/receipts (incl. authorName,
 *   issue #71).
 * @param mediaTypeName The media type name joined from GET /api/media-types.
 * @returns The title line, the meta line, and the two note lines.
 * @throws RangeError When a business date is not a valid calendar date
 *   (formatBusinessDate rejects it — a server contract breach).
 */
export function buildReceiptCardView(
  receipt: ReceiptListItem,
  mediaTypeName: string,
): ReceiptCardView {
  const typeAndQuantity = `${mediaTypeName} · ${receipt.quantity} шт.`;
  const hasNaming = receipt.naming !== null;

  const metaParts: string[] = [];
  if (hasNaming) {
    // With the именование as the title, the type and quantity would
    // otherwise be invisible on the row.
    metaParts.push(typeAndQuantity);
  }
  if (receipt.intakeDate !== null) {
    metaParts.push(formatBusinessDate(receipt.intakeDate));
  }
  // One author label per card (story 12): the server resolves it to the
  // intake author, or the handover author for «свои носители».
  metaParts.push(`автор: ${receipt.authorName}`);
  if (receipt.handoverDate !== null) {
    metaParts.push(`отдан ${formatBusinessDate(receipt.handoverDate)}`);
  }

  return {
    titleLine: receipt.naming ?? typeAndQuantity,
    metaLine: metaParts.join(' · '),
    intakeNoteLine:
      receipt.intakeNote === null ? null : `Заметка поступления: ${receipt.intakeNote}`,
    handoverNoteLine:
      receipt.handoverNote === null ? null : `Заметка отдачи: ${receipt.handoverNote}`,
  };
}