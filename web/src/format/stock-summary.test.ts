import { describe, expect, it } from 'vitest';
import { formatStockSummaryLine } from './stock-summary.js';

/**
 * The main-screen summary «В наличии: N поступлений · M проектов» is
 * pinned VERBATIM by decision #5 (spec #19, ticket #41): N is the
 * counter's receiptsInStock, M its projectsInStock (GET /api/receipts,
 * whole-registry). This test pins the exact template — word order,
 * separator, and the fixed plural forms — so a later «grammar fix» or
 * a re-word cannot silently drift from the pinned string.
 *
 * Note the deliberate absence of plural agreement (formatReceiptCount
 * exists for other texts): the spec fixes the line дословно, plural
 * forms included; see the module docstring of stock-summary.ts.
 */

describe('formatStockSummaryLine', () => {
  it('renders the pinned template with the counter values', () => {
    expect(formatStockSummaryLine(12, 5)).toBe('В наличии: 12 поступлений · 5 проектов');
  });

  it('keeps the pinned plural forms even for the numbers one and zero', () => {
    // «1 поступлений» is grammatically loose, but the string is pinned
    // verbatim by decision #5 — the template, not grammar, is the contract.
    expect(formatStockSummaryLine(1, 1)).toBe('В наличии: 1 поступлений · 1 проектов');
    expect(formatStockSummaryLine(0, 0)).toBe('В наличии: 0 поступлений · 0 проектов');
  });
});