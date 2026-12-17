import { describe, expect, it } from 'vitest';
import {
  filterRegistryProjects,
  hasActiveRegistryFilters,
  matchesReceiptDateFilters,
  NO_DATE_FILTERS,
  type RegistryDateFilters,
} from './registry-filters.js';
import type { ProjectSummary, ReceiptListItem } from '../api/types.js';
import { normalizeSearchText } from './search-normalization.js';

/**
 * The registry search and filters of the main screen (ticket #42,
 * stories 8–10). The server has no search parameter and no segment
 * filter (api-surface §3): the client fetches the whole receipts list
 * and filters it here — search, date bounds, and the segment combine
 * as one AND of card-level predicates. A project row survives when it
 * has at least one card passing every active predicate in the current
 * segment; a card matching by именование carries its naming into the
 * row (story 9).
 *
 * The date bounds follow the server's range semantics: inclusive
 * 'YYYY-MM-DD' bounds, and a NULL date never matches a range.
 */

function makeReceipt(overrides: Partial<ReceiptListItem> = {}): ReceiptListItem {
  return {
    id: 1,
    kind: 'intake',
    mediaTypeId: 1,
    quantity: 1,
    projectId: 1,
    naming: null,
    intakeDate: '2026-12-01',
    intakeAuthorId: 42,
    intakeNote: null,
    handoverDate: null,
    handoverAuthorId: null,
    handoverNote: null,
    photoPath: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    deletedAt: null,
    authorName: 'Автор Поступлений (@author)',
    ...overrides,
  };
}

const PROJECT_A: ProjectSummary = { id: 1, name: 'Проект А', receiptsCount: 2, photoPath: null };
const PROJECT_B: ProjectSummary = { id: 2, name: 'Проект Б', receiptsCount: 2, photoPath: null };
const PROJECT_C: ProjectSummary = { id: 3, name: 'Проект В', receiptsCount: 1, photoPath: null };
const ALL_PROJECTS = [PROJECT_A, PROJECT_B, PROJECT_C];

// The registry fixture, newest first like GET /api/receipts:
// A: one card in stock, one handed over; B: two cards in stock (one
// with именование «Ёлка», one without); C: one card in stock and one
// deleted card (deleted cards qualify nothing).
const RECEIPT_IN_STOCK_A = makeReceipt({
  id: 1,
  projectId: 1,
  naming: 'Диск 1',
  intakeDate: '2026-12-01',
});
const RECEIPT_HANDED_OVER_A = makeReceipt({
  id: 2,
  projectId: 1,
  naming: 'Диск 2',
  intakeDate: '2026-11-15',
  handoverDate: '2026-11-20',
});
const RECEIPT_IN_STOCK_B_NAMED = makeReceipt({
  id: 3,
  projectId: 2,
  naming: 'Ёлка',
  intakeDate: '2026-12-05',
});
const RECEIPT_IN_STOCK_B_UNNAMED = makeReceipt({
  id: 4,
  projectId: 2,
  intakeDate: '2026-10-01',
});
const RECEIPT_IN_STOCK_C = makeReceipt({
  id: 5,
  projectId: 3,
  naming: 'Диск 3',
  intakeDate: '2026-12-10',
});
const RECEIPT_DELETED_C = makeReceipt({
  id: 6,
  projectId: 3,
  naming: 'Удалённый',
  intakeDate: '2026-12-11',
  deletedAt: '2026-12-12T00:00:00.000Z',
});
const ALL_RECEIPTS = [
  RECEIPT_DELETED_C,
  RECEIPT_IN_STOCK_C,
  RECEIPT_IN_STOCK_B_NAMED,
  RECEIPT_HANDED_OVER_A,
  RECEIPT_IN_STOCK_A,
  RECEIPT_IN_STOCK_B_UNNAMED,
];

describe('matchesReceiptDateFilters', () => {
  it('lets every card through when no bound is set', () => {
    expect(matchesReceiptDateFilters(RECEIPT_IN_STOCK_A, NO_DATE_FILTERS)).toBe(true);
    // A card without dates is unconstrained when no range is active.
    const ownMediaCard = makeReceipt({ intakeDate: null, handoverDate: '2026-12-01' });
    expect(matchesReceiptDateFilters(ownMediaCard, NO_DATE_FILTERS)).toBe(true);
  });

  it('keeps a card whose intake date is inside the range, bounds inclusive', () => {
    const filters: RegistryDateFilters = {
      ...NO_DATE_FILTERS,
      intakeDateFrom: '2026-12-01',
      intakeDateTo: '2026-12-01',
    };
    expect(matchesReceiptDateFilters(RECEIPT_IN_STOCK_A, filters)).toBe(true);
  });

  it('drops a card whose intake date is outside the range', () => {
    const filters: RegistryDateFilters = { ...NO_DATE_FILTERS, intakeDateFrom: '2026-12-02' };
    expect(matchesReceiptDateFilters(RECEIPT_IN_STOCK_A, filters)).toBe(false);
  });

  it('never matches a NULL date against a range (server semantics)', () => {
    const intakeFrom: RegistryDateFilters = { ...NO_DATE_FILTERS, intakeDateFrom: '2026-01-01' };
    // An own_media card has no intake date: the intake range drops it.
    const ownMediaCard = makeReceipt({ intakeDate: null, handoverDate: '2026-12-01' });
    expect(matchesReceiptDateFilters(ownMediaCard, intakeFrom)).toBe(false);
    // An in-stock card has no handover date: the handover range drops it.
    const handoverFrom: RegistryDateFilters = { ...NO_DATE_FILTERS, handoverDateFrom: '2026-01-01' };
    expect(matchesReceiptDateFilters(RECEIPT_IN_STOCK_A, handoverFrom)).toBe(false);
  });

  it('requires a card to satisfy every active bound together', () => {
    const filters: RegistryDateFilters = {
      ...NO_DATE_FILTERS,
      intakeDateFrom: '2026-11-01',
      handoverDateTo: '2026-11-30',
    };
    // The handed-over card: intake 2026-11-15 (inside), handover
    // 2026-11-20 (inside) — both bounds hold.
    expect(matchesReceiptDateFilters(RECEIPT_HANDED_OVER_A, filters)).toBe(true);
    // The in-stock card: no handover date — the handover bound fails.
    expect(matchesReceiptDateFilters(RECEIPT_IN_STOCK_A, filters)).toBe(false);
  });

  it('drops a malformed card date from a range instead of crashing', () => {
    // The server contract guarantees valid dates; a contract breach
    // excludes the card from a narrowed list rather than throwing.
    const brokenCard = makeReceipt({ intakeDate: '2026-13-40' });
    const filters: RegistryDateFilters = { ...NO_DATE_FILTERS, intakeDateFrom: '2026-01-01' };
    expect(matchesReceiptDateFilters(brokenCard, filters)).toBe(false);
    // Without an active bound the malformed date is unconstrained.
    expect(matchesReceiptDateFilters(brokenCard, NO_DATE_FILTERS)).toBe(true);
  });
});

describe('hasActiveRegistryFilters', () => {
  it('is false without a query and without date bounds', () => {
    expect(hasActiveRegistryFilters('', NO_DATE_FILTERS)).toBe(false);
  });

  it('is true when the normalized query is active', () => {
    expect(hasActiveRegistryFilters('диск', NO_DATE_FILTERS)).toBe(true);
  });

  it('is true when any date bound is set', () => {
    const filters: RegistryDateFilters = { ...NO_DATE_FILTERS, handoverDateTo: '2026-12-31' };
    expect(hasActiveRegistryFilters('', filters)).toBe(true);
  });
});

describe('filterRegistryProjects', () => {
  it('returns every project with a card in the segment, in the project order', () => {
    const rows = filterRegistryProjects(ALL_PROJECTS, ALL_RECEIPTS, 'in-stock', '', NO_DATE_FILTERS);
    expect(rows.map((row) => row.project.id)).toEqual([1, 2, 3]);
    expect(rows.map((row) => row.matchedReceiptCount)).toEqual([1, 2, 1]);
    // Without a search there are no matched именование to report.
    expect(rows.every((row) => row.matchedNamings.length === 0)).toBe(true);
  });

  it('hides projects without a card in the other segment', () => {
    const rows = filterRegistryProjects(
      ALL_PROJECTS,
      ALL_RECEIPTS,
      'handed-over',
      '',
      NO_DATE_FILTERS,
    );
    expect(rows.map((row) => row.project.id)).toEqual([1]);
    expect(rows[0]?.matchedReceiptCount).toBe(1);
  });

  it('matches by именование and reports the matched namings with their project (story 9)', () => {
    const rows = filterRegistryProjects(ALL_PROJECTS, ALL_RECEIPTS, 'in-stock', 'диск', NO_DATE_FILTERS);
    // Projects A and C have cards whose именование contains «диск»; B has none.
    expect(rows.map((row) => row.project.id)).toEqual([1, 3]);
    expect(rows[0]?.matchedNamings).toEqual(['Диск 1']);
    expect(rows[1]?.matchedNamings).toEqual(['Диск 3']);
    // The handed-over «Диск 2» is outside the «В наличии» segment, so
    // project A counts one card and lists one именование.
    expect(rows[0]?.matchedReceiptCount).toBe(1);
  });

  it('matches by project name without naming matches', () => {
    const rows = filterRegistryProjects(
      ALL_PROJECTS,
      ALL_RECEIPTS,
      'in-stock',
      'проект б',
      NO_DATE_FILTERS,
    );
    expect(rows.map((row) => row.project.id)).toEqual([2]);
    expect(rows[0]?.matchedNamings).toEqual([]);
    expect(rows[0]?.matchedReceiptCount).toBe(2);
  });

  it('is case- and ё-insensitive and keeps the original именование text', () => {
    // The screen normalizes the query once per render (the same seam
    // the filter expects); the normalized query must still find the
    // normalized именование.
    const rows = filterRegistryProjects(
      ALL_PROJECTS,
      ALL_RECEIPTS,
      'in-stock',
      normalizeSearchText('ЁЛКА'),
      NO_DATE_FILTERS,
    );
    expect(rows.map((row) => row.project.id)).toEqual([2]);
    // The row reports the именование as stored, not the normalized form.
    expect(rows[0]?.matchedNamings).toEqual(['Ёлка']);
  });

  it('tolerates whitespace around the query', () => {
    const rows = filterRegistryProjects(
      ALL_PROJECTS,
      ALL_RECEIPTS,
      'in-stock',
      normalizeSearchText('  диск 1 '),
      NO_DATE_FILTERS,
    );
    expect(rows.map((row) => row.project.id)).toEqual([1]);
    expect(rows[0]?.matchedNamings).toEqual(['Диск 1']);
  });

  it('combines the date filter with the search', () => {
    // «диск» matches A (2026-12-01) and C (2026-12-10); the intake
    // bound drops A's card.
    const filters: RegistryDateFilters = { ...NO_DATE_FILTERS, intakeDateFrom: '2026-12-05' };
    const rows = filterRegistryProjects(ALL_PROJECTS, ALL_RECEIPTS, 'in-stock', 'диск', filters);
    expect(rows.map((row) => row.project.id)).toEqual([3]);
  });

  it('combines the handover date filter with the segment', () => {
    const filters: RegistryDateFilters = { ...NO_DATE_FILTERS, handoverDateFrom: '2026-11-01' };
    const rows = filterRegistryProjects(
      ALL_PROJECTS,
      ALL_RECEIPTS,
      'handed-over',
      '',
      filters,
    );
    expect(rows.map((row) => row.project.id)).toEqual([1]);
    expect(rows[0]?.matchedReceiptCount).toBe(1);
  });

  it('drops every in-stock card under a handover date filter', () => {
    // A NULL handover date never matches a range: «В наличии» cards
    // cannot survive a handover bound.
    const filters: RegistryDateFilters = { ...NO_DATE_FILTERS, handoverDateFrom: '2026-01-01' };
    const rows = filterRegistryProjects(ALL_PROJECTS, ALL_RECEIPTS, 'in-stock', '', filters);
    expect(rows).toEqual([]);
  });

  it('excludes deleted cards from the search', () => {
    // The normalized query «удален» does hit the deleted card's
    // «Удалённый», but the card is deleted and qualifies nothing.
    const rows = filterRegistryProjects(
      ALL_PROJECTS,
      ALL_RECEIPTS,
      'in-stock',
      normalizeSearchText('удалён'),
      NO_DATE_FILTERS,
    );
    expect(rows).toEqual([]);
  });

  it('lists each distinct именование of a project once', () => {
    const duplicateNamingReceipt = makeReceipt({
      id: 7,
      projectId: 1,
      naming: 'Диск 1',
      intakeDate: '2026-12-02',
    });
    const rows = filterRegistryProjects(
      ALL_PROJECTS,
      [...ALL_RECEIPTS, duplicateNamingReceipt],
      'in-stock',
      'диск 1',
      NO_DATE_FILTERS,
    );
    expect(rows[0]?.matchedNamings).toEqual(['Диск 1']);
    expect(rows[0]?.matchedReceiptCount).toBe(2);
  });

  it('ignores a receipt whose project is not in the project list', () => {
    const orphanReceipt = makeReceipt({
      id: 8,
      projectId: 99,
      naming: 'Сирота',
      intakeDate: '2026-12-09',
    });
    const rows = filterRegistryProjects(
      ALL_PROJECTS,
      [...ALL_RECEIPTS, orphanReceipt],
      'in-stock',
      'сирота',
      NO_DATE_FILTERS,
    );
    expect(rows).toEqual([]);
  });
});