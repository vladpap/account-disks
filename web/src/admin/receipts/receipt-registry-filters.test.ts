import { describe, expect, it } from 'vitest';
import type { ProjectSummary, ReceiptListItem } from '../../api/types.js';
import { NO_DATE_FILTERS } from '../../screens/registry-filters.js';
import { normalizeSearchText } from '../../screens/search-normalization.js';
import {
  filterAdminReceipts,
  hasActiveAdminRegistryFilters,
  type AdminRegistryFilters,
} from './receipt-registry-filters.js';

/**
 * The admin registry filter seam (issue #49, spec #20): the screen
 * fetches the whole card list (GET /api/receipts — administrators
 * receive deleted cards too) and narrows it in the browser, the same
 * pattern as the participant registry (screens/registry-filters.ts):
 * the server has no free-text search, and the list has no pagination.
 *
 * These tests pin the ticket's semantics:
 * - the search matches the project name and the именование (the
 *   mini-app's registry search semantics, normalized the same way);
 * - the filters are the project and the intake/handover date ranges;
 * - deleted cards stay in the result — they are the point of this
 *   screen (the participant registry hides them, this one marks them);
 * - everything combines as one AND; the server order survives.
 */

/** Builds a card with the server-shape defaults; tests override what matters. */
function makeReceipt(overrides: Partial<ReceiptListItem> = {}): ReceiptListItem {
  return {
    id: 1,
    kind: 'intake',
    mediaTypeId: 1,
    quantity: 1,
    projectId: 100,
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
    authorName: 'Автор',
    ...overrides,
  };
}

/** Builds a project summary for the name joins the search needs. */
function makeProject(id: number, name: string): ProjectSummary {
  return { id, name, receiptsCount: 0, photoPath: null };
}

const PROJECTS: ProjectSummary[] = [
  makeProject(100, 'Проект Алфея'),
  makeProject(200, 'Ёлки и ёжик'),
];

/** A filter state with everything deactivated except what a test sets. */
function filtersWith(overrides: Partial<AdminRegistryFilters> = {}): AdminRegistryFilters {
  return {
    normalizedQuery: '',
    projectIdFilter: undefined,
    dateFilters: NO_DATE_FILTERS,
    ...overrides,
  };
}

describe('filterAdminReceipts', () => {
  it('returns every card, deleted ones included, when no filter is active', () => {
    const liveCard = makeReceipt({ id: 1 });
    const deletedCard = makeReceipt({ id: 2, deletedAt: '2026-12-10T08:00:00.000Z' });

    const filtered = filterAdminReceipts([liveCard, deletedCard], PROJECTS, filtersWith());

    expect(filtered).toEqual([liveCard, deletedCard]);
  });

  it('keeps deleted cards in the result — the registry is the only place admins see them', () => {
    const deletedCard = makeReceipt({
      id: 7,
      naming: 'Список удалённых',
      deletedAt: '2026-12-10T08:00:00.000Z',
    });

    const filtered = filterAdminReceipts([deletedCard], PROJECTS, filtersWith());

    expect(filtered).toEqual([deletedCard]);
  });

  it('searches the именование, normalized like the mini-app search (case, ё→е, spaces)', () => {
    const firstCard = makeReceipt({ id: 1, naming: 'Ёлочный список' });
    const secondCard = makeReceipt({ id: 2, naming: 'Другая карточка' });

    const filtered = filterAdminReceipts(
      [firstCard, secondCard],
      PROJECTS,
      filtersWith({ normalizedQuery: normalizeSearchText('ёлочный  список') }),
    );

    expect(filtered).toEqual([firstCard]);
  });

  it('searches the project name', () => {
    const alphaCard = makeReceipt({ id: 1, projectId: 100 });
    const otherCard = makeReceipt({ id: 2, projectId: 200 });

    const filtered = filterAdminReceipts(
      [alphaCard, otherCard],
      PROJECTS,
      filtersWith({ normalizedQuery: normalizeSearchText('алфея') }),
    );

    expect(filtered).toEqual([alphaCard]);
  });

  it('excludes cards that match neither the именование nor the project name', () => {
    const matchingCard = makeReceipt({ id: 1, naming: 'Нужная карточка' });
    const unrelatedCard = makeReceipt({ id: 2, naming: 'Не та карточка', projectId: 200 });

    const filtered = filterAdminReceipts(
      [matchingCard, unrelatedCard],
      PROJECTS,
      filtersWith({ normalizedQuery: normalizeSearchText('нужная') }),
    );

    expect(filtered).toEqual([matchingCard]);
  });

  it('never matches a card without именование by naming (own-media shape)', () => {
    const cardWithoutNaming = makeReceipt({ id: 1, naming: null, projectId: 200 });

    const filtered = filterAdminReceipts(
      [cardWithoutNaming],
      PROJECTS,
      filtersWith({ normalizedQuery: normalizeSearchText('диск') }),
    );

    expect(filtered).toEqual([]);
  });

  it('narrows to the selected project', () => {
    const alphaCard = makeReceipt({ id: 1, projectId: 100 });
    const otherProjectCard = makeReceipt({ id: 2, projectId: 200 });

    const filtered = filterAdminReceipts(
      [alphaCard, otherProjectCard],
      PROJECTS,
      filtersWith({ projectIdFilter: 100 }),
    );

    expect(filtered).toEqual([alphaCard]);
  });

  it('narrows by inclusive intake date bounds; a null date never matches an active range', () => {
    const firstDayCard = makeReceipt({ id: 1, intakeDate: '2026-12-01' });
    const insideCard = makeReceipt({ id: 2, intakeDate: '2026-12-15' });
    const afterCard = makeReceipt({ id: 3, intakeDate: '2026-12-31' });
    const ownMediaCard = makeReceipt({ id: 4, intakeDate: null });

    const filtered = filterAdminReceipts(
      [firstDayCard, insideCard, afterCard, ownMediaCard],
      PROJECTS,
      filtersWith({
        dateFilters: {
          ...NO_DATE_FILTERS,
          intakeDateFrom: '2026-12-01',
          intakeDateTo: '2026-12-31',
        },
      }),
    );

    expect(filtered).toEqual([firstDayCard, insideCard, afterCard]);
  });

  it('narrows by inclusive handover date bounds', () => {
    const handedEarly = makeReceipt({ id: 1, handoverDate: '2026-11-15' });
    const handedLate = makeReceipt({ id: 2, handoverDate: '2026-12-20' });
    const inStockCard = makeReceipt({ id: 3, handoverDate: null });

    const filtered = filterAdminReceipts(
      [handedEarly, handedLate, inStockCard],
      PROJECTS,
      filtersWith({
        dateFilters: { ...NO_DATE_FILTERS, handoverDateFrom: '2026-12-01' },
      }),
    );

    expect(filtered).toEqual([handedLate]);
  });

  it('combines the search, the project filter, and the date ranges as one AND', () => {
    const matchingCard = makeReceipt({
      id: 1,
      projectId: 100,
      naming: 'Карточка под запрос',
      intakeDate: '2026-12-10',
    });
    const wrongProjectCard = makeReceipt({
      id: 2,
      projectId: 200,
      naming: 'Карточка под запрос',
      intakeDate: '2026-12-10',
    });
    const wrongDateCard = makeReceipt({
      id: 3,
      projectId: 100,
      naming: 'Карточка под запрос',
      intakeDate: '2026-11-10',
    });
    const wrongNamingCard = makeReceipt({
      id: 4,
      projectId: 100,
      naming: 'Другая карточка',
      intakeDate: '2026-12-10',
    });

    const filtered = filterAdminReceipts(
      [matchingCard, wrongProjectCard, wrongDateCard, wrongNamingCard],
      PROJECTS,
      filtersWith({
        normalizedQuery: normalizeSearchText('под запрос'),
        projectIdFilter: 100,
        dateFilters: { ...NO_DATE_FILTERS, intakeDateFrom: '2026-12-01' },
      }),
    );

    expect(filtered).toEqual([matchingCard]);
  });

  it('keeps the server order (newest first) of the surviving cards', () => {
    const oldest = makeReceipt({ id: 1, createdAt: '2026-12-01T10:00:00.000Z' });
    const newest = makeReceipt({ id: 2, createdAt: '2026-12-17T10:00:00.000Z' });

    const filtered = filterAdminReceipts([newest, oldest], PROJECTS, filtersWith());

    expect(filtered.map((receipt) => receipt.id)).toEqual([2, 1]);
  });

  it('matches a card whose project is missing from the project list by именование only', () => {
    const orphanCard = makeReceipt({ id: 1, projectId: 999, naming: 'Сиротская карточка' });

    const byNaming = filterAdminReceipts(
      [orphanCard],
      PROJECTS,
      filtersWith({ normalizedQuery: normalizeSearchText('сиротская') }),
    );
    const byProjectName = filterAdminReceipts(
      [orphanCard],
      PROJECTS,
      filtersWith({ normalizedQuery: normalizeSearchText('алфея') }),
    );

    expect(byNaming).toEqual([orphanCard]);
    expect(byProjectName).toEqual([]);
  });
});

describe('hasActiveAdminRegistryFilters', () => {
  it('is false when the query, the project, and every date bound are unset', () => {
    expect(hasActiveAdminRegistryFilters(filtersWith())).toBe(false);
  });

  it('is true for a non-empty normalized query', () => {
    expect(hasActiveAdminRegistryFilters(filtersWith({ normalizedQuery: normalizeSearchText('диск') }))).toBe(true);
  });

  it('is true for a selected project', () => {
    expect(hasActiveAdminRegistryFilters(filtersWith({ projectIdFilter: 100 }))).toBe(true);
  });

  it('is true for each date bound', () => {
    const bounds = ['intakeDateFrom', 'intakeDateTo', 'handoverDateFrom', 'handoverDateTo'] as const;
    for (const bound of bounds) {
      const dateFilters = { ...NO_DATE_FILTERS, [bound]: '2026-12-01' };
      expect(hasActiveAdminRegistryFilters(filtersWith({ dateFilters }))).toBe(true);
    }
  });
});

