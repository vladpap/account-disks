/**
 * The single display stand-in for a card field that has no value
 * (spec #20).
 *
 * Three admin display seams used to keep their own em-dash constant —
 * the card screen's field lines (receipt-card-view.ts), the registry
 * row's missing dates (receipt-registry-rows.ts), and the journal
 * «было → стало» line of an emptied field (journal-format.ts). One
 * constant keeps the wording from forking: the same em dash stands for
 * «no value» everywhere — an own-media card has no intake, an in-stock
 * card has no handover, a card without именование or note shows the
 * dash instead of an empty row, and a field emptied by a correction
 * shows the dash on its «было» side.
 */

/**
 * The placeholder for a field the card does not have or that was
 * emptied: an em dash (U+2014), never an empty string and never
 * «null»/«undefined».
 */
export const MISSING_FIELD_PLACEHOLDER = '—';