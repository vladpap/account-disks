import { describe, expect, it } from 'vitest';
import type { ReceiptListItem } from '../../api/types.js';
import {
  buildAdminReceiptRowView,
  DELETED_MARKER_LABEL,
} from './receipt-registry-rows.js';

/**
 * The admin registry row seam (issue #49, spec #20): the screen renders
 * dense rows, so one pure module assembles the display lines of a card
 * from the card plus its server-side joins (the project name and the
 * media type name). Wording follows the GLOSSARY.md terms and the
 * mini-app's card-row conventions («автор: …», «N шт.»); every business
 * date rides through formatBusinessDate — the same pure seam the other
 * screens use.
 *
 * The admin-specific piece: the deletion marker. Deleted cards stay
 * visible in this registry (the only place admins see them), and the
 * screen marks them with DELETED_MARKER_LABEL — GLOSSARY terminology
 * («удалён»), never «лог» or «аудит» vocabulary.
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
    authorName: 'Иван Петров (@ivan)',
    ...overrides,
  };
}

const ROW_CONTEXT = { projectName: 'Проект Алфея', mediaTypeName: 'диск' };

describe('buildAdminReceiptRowView', () => {
  it('uses the именование as the label line when the card has one', () => {
    const view = buildAdminReceiptRowView(
      makeReceipt({ naming: 'Ёлочный список' }),
      ROW_CONTEXT,
    );

    expect(view.labelLine).toBe('Ёлочный список');
  });

  it('falls back to «<тип> · <количество> шт.» without an именование', () => {
    const view = buildAdminReceiptRowView(makeReceipt({ quantity: 5 }), ROW_CONTEXT);

    expect(view.labelLine).toBe('диск · 5 шт.');
  });

  it('reports the project, type, quantity, both dates, and the author in the meta line', () => {
    const view = buildAdminReceiptRowView(
      makeReceipt({
        naming: 'Карточка',
        quantity: 3,
        intakeDate: '2026-12-01',
        handoverDate: '2026-12-15',
      }),
      ROW_CONTEXT,
    );

    expect(view.metaLine).toBe(
      'Проект Алфея · диск · 3 шт. · поступление: 2026-12-01 · отдача: 2026-12-15 · автор: Иван Петров (@ivan)',
    );
  });

  it('renders a missing date as an em dash (own media has no intake; in stock has no handover)', () => {
    const inStockView = buildAdminReceiptRowView(makeReceipt(), ROW_CONTEXT);
    const ownMediaView = buildAdminReceiptRowView(
      makeReceipt({ kind: 'own_media', intakeDate: null, handoverDate: '2026-12-10' }),
      ROW_CONTEXT,
    );

    expect(inStockView.metaLine).toContain('поступление: 2026-12-01 · отдача: —');
    expect(ownMediaView.metaLine).toContain('поступление: — · отдача: 2026-12-10');
  });

  it('marks deleted cards and leaves live cards unmarked', () => {
    const deletedView = buildAdminReceiptRowView(
      makeReceipt({ deletedAt: '2026-12-10T08:00:00.000Z' }),
      ROW_CONTEXT,
    );
    const liveView = buildAdminReceiptRowView(makeReceipt(), ROW_CONTEXT);

    expect(deletedView.isDeleted).toBe(true);
    expect(liveView.isDeleted).toBe(false);
  });

  it('rejects a business date that is not a real calendar date (server contract breach)', () => {
    expect(() =>
      buildAdminReceiptRowView(makeReceipt({ intakeDate: '2026-02-30' }), ROW_CONTEXT),
    ).toThrow(RangeError);
  });
});

describe('DELETED_MARKER_LABEL', () => {
  it('is the glossary marker «Удалён»', () => {
    expect(DELETED_MARKER_LABEL).toBe('Удалён');
  });
});