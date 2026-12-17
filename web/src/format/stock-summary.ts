/**
 * The main-screen summary line «В наличии: N поступлений · M проектов»
 * (решение #5, spec #19, ticket #41).
 *
 * The line is pinned VERBATIM: the wording, the word order, the
 * separator, and the plural forms are fixed by decision #5, so this
 * function substitutes the counter numbers into the pinned template
 * and nothing else. In particular it does NOT apply Russian plural
 * agreement («1 поступление»): that would change the pinned string.
 * The agreement-aware phrasing lives in receipt-count.ts and serves
 * the free-wording texts (the project rows), not this line.
 *
 * N and M come from the whole-registry counter of GET /api/receipts
 * (counter.receiptsInStock, counter.projectsInStock), which is
 * filter-independent by design.
 */

/**
 * Builds the summary line from the «в наличии» counter values.
 *
 * @param receiptsInStock The counter's receiptsInStock (N).
 * @param projectsInStock The counter's projectsInStock (M).
 * @returns The pinned line «В наличии: N поступлений · M проектов»
 *   with the numbers substituted.
 */
export function formatStockSummaryLine(receiptsInStock: number, projectsInStock: number): string {
  return `В наличии: ${receiptsInStock} поступлений · ${projectsInStock} проектов`;
}