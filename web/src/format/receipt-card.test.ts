import { describe, expect, it } from 'vitest';
import { buildReceiptCardView } from './receipt-card.js';
import type { ReceiptListItem } from '../api/types.js';

/**
 * The project-screen card rows (ticket #43, story 12) show one card's
 * photo, media type name, quantity, intake date, author, именование,
 * заметка поступления, and — for handed-over cards — заметка отдачи.
 * buildReceiptCardView is the pure seam that turns a card plus its
 * media type name into the display lines; these tests pin the Russian
 * wording (GLOSSARY.md terms only), the field coverage, and the rule
 * that every business date rides through formatBusinessDate — the same
 * pure function the main screen uses (ticket #43 acceptance criterion).
 *
 * The fixtures mirror the server response shapes pinned by
 * server/src/routes/receipts.ts (ReceiptListItem incl. authorName,
 * issue #71).
 */

const AUTHOR_NAME = 'Иван Петров (@ivan)';

function makeReceipt(overrides: Partial<ReceiptListItem> = {}): ReceiptListItem {
  return {
    id: 1,
    kind: 'intake',
    mediaTypeId: 1,
    quantity: 3,
    projectId: 1,
    naming: 'Рилс №7 — мастер',
    intakeDate: '2026-12-01',
    intakeAuthorId: 42,
    intakeNote: null,
    handoverDate: null,
    handoverAuthorId: null,
    handoverNote: null,
    photoPath: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    deletedAt: null,
    authorName: AUTHOR_NAME,
    ...overrides,
  };
}

describe('buildReceiptCardView', () => {
  it('shows the именование as the title and the type, quantity, intake date and author in the meta line', () => {
    const view = buildReceiptCardView(makeReceipt(), 'диск');

    expect(view.titleLine).toBe('Рилс №7 — мастер');
    expect(view.metaLine).toBe('диск · 3 шт. · 2026-12-01 · автор: Иван Петров (@ivan)');
    expect(view.intakeNoteLine).toBeNull();
    expect(view.handoverNoteLine).toBeNull();
  });

  it('falls back to «тип · количество шт.» as the title when there is no именование, and does not repeat them in the meta line', () => {
    const view = buildReceiptCardView(makeReceipt({ naming: null }), 'LTO-кассета');

    expect(view.titleLine).toBe('LTO-кассета · 3 шт.');
    expect(view.metaLine).toBe('2026-12-01 · автор: Иван Петров (@ivan)');
  });

  it('adds the handover date and the заметка отдачи line for a handed-over card', () => {
    const view = buildReceiptCardView(
      makeReceipt({ handoverDate: '2026-12-10', handoverNote: 'Отдано частями' }),
      'диск',
    );

    expect(view.metaLine).toBe(
      'диск · 3 шт. · 2026-12-01 · автор: Иван Петров (@ivan) · отдан 2026-12-10',
    );
    expect(view.handoverNoteLine).toBe('Заметка отдачи: Отдано частями');
  });

  it('shows the заметка поступления line only when the note exists', () => {
    const withNote = buildReceiptCardView(makeReceipt({ intakeNote: 'Плёнка с дублями' }), 'диск');
    expect(withNote.intakeNoteLine).toBe('Заметка поступления: Плёнка с дублями');

    const withoutNote = buildReceiptCardView(makeReceipt(), 'диск');
    expect(withoutNote.intakeNoteLine).toBeNull();
  });

  it('renders a «свои носители» card without an intake date: the handover author stands as the author', () => {
    const ownMediaCard = makeReceipt({
      kind: 'own_media',
      naming: null,
      intakeDate: null,
      intakeAuthorId: null,
      handoverDate: '2026-12-10',
    });
    const view = buildReceiptCardView(ownMediaCard, 'DVD');

    expect(view.titleLine).toBe('DVD · 3 шт.');
    expect(view.metaLine).toBe(`автор: ${AUTHOR_NAME} · отдан 2026-12-10`);
  });

  it('routes every business date through formatBusinessDate: a broken date is rejected', () => {
    // formatBusinessDate throws RangeError on a non-calendar value; the
    // card view must not swallow it (the server contract guarantees
    // valid dates, so a break is a contract breach worth surfacing).
    expect(() => buildReceiptCardView(makeReceipt({ intakeDate: '2026-02-30' }), 'диск')).toThrow(
      RangeError,
    );
    expect(() =>
      buildReceiptCardView(makeReceipt({ handoverDate: '2026-13-01' }), 'диск'),
    ).toThrow(RangeError);
  });
});