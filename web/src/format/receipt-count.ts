/**
 * Russian plural agreement for receipt counts (ticket #41).
 *
 * A project row shows its receipt count («число поступлений»); in
 * Russian the noun must agree with the number. This pure function owns
 * that agreement so every surface that shows a count phrases it the
 * same way.
 *
 * Scope note: the main-screen summary «В наличии: N поступлений ·
 * M проектов» does NOT go through this function — decision #5 pins that
 * line verbatim (see the comment in main-screen.tsx). This function
 * serves the free-wording texts, like the project-row meta line.
 */

/** The noun «поступление» in its three Russian plural forms. */
const RECEIPT_NOUN_FORMS = {
  /** One item: 1, 21, 101, ... */
  singular: 'поступление',
  /** A few items: 2–4, 22–24, 102–104, ... */
  paucal: 'поступления',
  /** Many items: 0, 5–20, 25–31, 11–14, ... (the default form). */
  plural: 'поступлений',
} as const;

/**
 * Formats a receipt count as «N <noun in the right form>».
 *
 * The server counts are non-negative whole numbers (receiptsCount of
 * GET /api/projects); a non-integer value takes the default plural
 * form rather than guessing an agreement.
 *
 * @param receiptCount The receipt count to phrase.
 * @returns The count and the agreed noun form, e.g. «3 поступления».
 */
export function formatReceiptCount(receiptCount: number): string {
  const nounForm = selectNounForm(receiptCount);
  return `${receiptCount} ${nounForm}`;
}

/**
 * Picks the noun form by the standard Russian rules: the ending of the
 * number decides, with the tens-11–14 block as the exception.
 *
 * @param receiptCount The receipt count.
 * @returns One of the three noun forms.
 */
function selectNounForm(receiptCount: number): string {
  if (!Number.isInteger(receiptCount)) {
    return RECEIPT_NOUN_FORMS.plural;
  }
  const remainderByTen = receiptCount % 10;
  const remainderByHundred = receiptCount % 100;
  if (remainderByTen === 1 && remainderByHundred !== 11) {
    return RECEIPT_NOUN_FORMS.singular;
  }
  if (remainderByTen >= 2 && remainderByTen <= 4 && (remainderByHundred < 12 || remainderByHundred > 14)) {
    return RECEIPT_NOUN_FORMS.paucal;
  }
  return RECEIPT_NOUN_FORMS.plural;
}