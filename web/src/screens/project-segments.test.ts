import { describe, expect, it } from 'vitest';
import {
  filterProjectsBySegment,
  filterReceiptsBySegment,
  isReceiptHandedOver,
  isReceiptInStock,
} from './project-segments.js';
import type { ProjectSummary, ReceiptListItem } from '../api/types.js';

/**
 * The segment control «В наличии / Отдан заказчику» switches the
 * project list (ticket #41). Statuses are derived, never stored
 * (docs/data-model.md, api-surface §3): the server has no segment
 * filter, so the client derives a card's state from its dates and a
 * project qualifies for a segment when it has at least one card in
 * that state.
 *
 * The derivations pinned here are the ones the server itself uses:
 * «в наличии» is a card with an intake date and no handover date (the
 * glossary definition and the getInStockCounter condition alike),
 * «отдан заказчику» is a card with a handover date — which own_media
 * cards are born with. Deleted cards never qualify a project, matching
 * the counter, which excludes them.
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
const PROJECT_B: ProjectSummary = { id: 2, name: 'Проект Б', receiptsCount: 1, photoPath: null };
const PROJECT_C: ProjectSummary = { id: 3, name: 'Проект В', receiptsCount: 0, photoPath: null };

describe('isReceiptInStock', () => {
  it('is true only for a card with an intake date and no handover date', () => {
    expect(isReceiptInStock(makeReceipt())).toBe(true);
  });

  it('is false for a handed-over card', () => {
    expect(isReceiptInStock(makeReceipt({ handoverDate: '2026-12-10' }))).toBe(false);
  });

  it('is false for an own_media card, even though it has no intake date', () => {
    // Own media is born handed over; a card without an intake date is
    // never «в наличии» (the counter requires intakeDate IS NOT NULL too).
    const ownMediaCard = makeReceipt({
      kind: 'own_media',
      intakeDate: null,
      intakeAuthorId: null,
      handoverDate: '2026-12-10',
    });
    expect(isReceiptInStock(ownMediaCard)).toBe(false);
  });
});

describe('isReceiptHandedOver', () => {
  it('is true for a card with a handover date, including own media', () => {
    expect(isReceiptHandedOver(makeReceipt({ handoverDate: '2026-12-10' }))).toBe(true);
    const ownMediaCard = makeReceipt({
      kind: 'own_media',
      intakeDate: null,
      intakeAuthorId: null,
      handoverDate: '2026-12-10',
    });
    expect(isReceiptHandedOver(ownMediaCard)).toBe(true);
  });

  it('is false while the card has no handover date', () => {
    expect(isReceiptHandedOver(makeReceipt())).toBe(false);
  });
});

describe('filterProjectsBySegment', () => {
  it('keeps a project in a segment when it has at least one card in that state', () => {
    const receipts = [
      makeReceipt({ id: 10, projectId: 1 }), // project A: in stock
      makeReceipt({ id: 11, projectId: 2, handoverDate: '2026-12-10' }), // project B: handed over
      makeReceipt({ id: 12, projectId: 2 }), // project B also has an in-stock card
    ];

    expect(filterProjectsBySegment([PROJECT_A, PROJECT_B], receipts, 'in-stock')).toEqual([
      PROJECT_A,
      PROJECT_B,
    ]);
    expect(filterProjectsBySegment([PROJECT_A, PROJECT_B], receipts, 'handed-over')).toEqual([
      PROJECT_B,
    ]);
  });

  it('drops projects without any card in the segment, keeping the server order', () => {
    // The server orders projects by name ASC; the filter must not reorder.
    const receipts = [makeReceipt({ id: 10, projectId: 3, handoverDate: '2026-12-10' })];

    expect(filterProjectsBySegment([PROJECT_A, PROJECT_B, PROJECT_C], receipts, 'in-stock')).toEqual([]);
    expect(filterProjectsBySegment([PROJECT_A, PROJECT_B, PROJECT_C], receipts, 'handed-over')).toEqual([
      PROJECT_C,
    ]);
  });

  it('lets own_media cards qualify a project for «Отдан заказчику» only', () => {
    const ownMediaCard = makeReceipt({
      id: 20,
      kind: 'own_media',
      projectId: 2,
      intakeDate: null,
      intakeAuthorId: null,
      handoverDate: '2026-12-10',
    });

    expect(filterProjectsBySegment([PROJECT_A, PROJECT_B], [ownMediaCard], 'in-stock')).toEqual([]);
    expect(filterProjectsBySegment([PROJECT_A, PROJECT_B], [ownMediaCard], 'handed-over')).toEqual([
      PROJECT_B,
    ]);
  });

  it('ignores soft-deleted cards, which only administrators ever see', () => {
    // The counter excludes deleted cards; a deleted card must not keep
    // its project in a segment either.
    const deletedInStockCard = makeReceipt({ id: 30, projectId: 1, deletedAt: '2026-12-05T09:00:00.000Z' });

    expect(filterProjectsBySegment([PROJECT_A], [deletedInStockCard], 'in-stock')).toEqual([]);
  });

  it('returns no projects when there are no cards at all', () => {
    expect(filterProjectsBySegment([PROJECT_A, PROJECT_B], [], 'in-stock')).toEqual([]);
    expect(filterProjectsBySegment([PROJECT_A, PROJECT_B], [], 'handed-over')).toEqual([]);
  });
});
describe('filterReceiptsBySegment', () => {
  // The same segment works INSIDE the project (ticket #43, story 14):
  // the derivations are the ones filterProjectsBySegment applies
  // project-wide, now per card of the open project.

  it('keeps only the cards in the segment, in the server order (newest first)', () => {
    const inStockCard = makeReceipt({ id: 1 });
    const handedOverCard = makeReceipt({ id: 2, handoverDate: '2026-12-10' });
    const receipts = [inStockCard, handedOverCard];

    expect(filterReceiptsBySegment(receipts, 'in-stock')).toEqual([inStockCard]);
    expect(filterReceiptsBySegment(receipts, 'handed-over')).toEqual([handedOverCard]);
  });

  it('lets own_media cards appear in «Отдан заказчику» only', () => {
    const ownMediaCard = makeReceipt({
      id: 3,
      kind: 'own_media',
      intakeDate: null,
      intakeAuthorId: null,
      handoverDate: '2026-12-10',
    });

    expect(filterReceiptsBySegment([ownMediaCard], 'in-stock')).toEqual([]);
    expect(filterReceiptsBySegment([ownMediaCard], 'handed-over')).toEqual([ownMediaCard]);
  });

  it('drops soft-deleted cards, which only administrators ever see', () => {
    // Consistent with filterProjectsBySegment and the counter: a
    // deleted card must not leak into the project's segment view.
    const deletedCard = makeReceipt({ id: 4, deletedAt: '2026-12-05T09:00:00.000Z' });

    expect(filterReceiptsBySegment([deletedCard], 'in-stock')).toEqual([]);
    expect(filterReceiptsBySegment([deletedCard], 'handed-over')).toEqual([]);
  });

  it('returns an empty list when there are no cards at all', () => {
    expect(filterReceiptsBySegment([], 'in-stock')).toEqual([]);
    expect(filterReceiptsBySegment([], 'handed-over')).toEqual([]);
  });
});

describe('status derivations on any shape carrying the two business dates', () => {
  // Issue #50: the admin card screen derives the status of a card from
  // its detail read (GET /api/receipts/:id), which is not a
  // ReceiptListItem. Statuses are derived from dates only, so the
  // derivations read the two date fields and nothing else — the same
  // glossary rule on every source.

  it('classifies a detail-shaped card (dates only) like the list item', () => {
    const inStockDetail = { intakeDate: '2026-12-01', handoverDate: null };
    const handedOverDetail = { intakeDate: '2026-12-01', handoverDate: '2026-12-10' };
    const ownMediaDetail = { intakeDate: null, handoverDate: '2026-12-10' };

    expect(isReceiptInStock(inStockDetail)).toBe(true);
    expect(isReceiptHandedOver(inStockDetail)).toBe(false);

    expect(isReceiptInStock(handedOverDetail)).toBe(false);
    expect(isReceiptHandedOver(handedOverDetail)).toBe(true);

    expect(isReceiptInStock(ownMediaDetail)).toBe(false);
    expect(isReceiptHandedOver(ownMediaDetail)).toBe(true);
  });
});
