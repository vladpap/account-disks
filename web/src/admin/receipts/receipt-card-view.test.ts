import { describe, expect, it } from 'vitest';
import type { ReceiptCardDetail } from '../../api/types.js';
import {
  buildReceiptCardDetailView,
  HANDED_OVER_STATUS_LABEL,
  IN_STOCK_STATUS_LABEL,
} from './receipt-card-view.js';

/**
 * The admin card screen (issue #50, spec #20) shows every field of one
 * card; this pure seam assembles the display lines from the detail
 * answer (GET /api/receipts/:id) plus the two справочник joins the
 * screen loaded. Wording follows GLOSSARY.md («поступление», «отдача»,
 * «в наличии», «отдан заказчику»; never «лог»/«аудит»), business dates
 * ride through formatBusinessDate, and the status is derived from the
 * dates through the shared project-segments derivations — the same
 * rule the mini app's segment control uses.
 */

function makeCard(overrides: Partial<ReceiptCardDetail> = {}): ReceiptCardDetail {
  return {
    id: 1,
    kind: 'intake',
    mediaTypeId: 1,
    quantity: 3,
    projectId: 7,
    naming: null,
    intakeDate: '2026-12-01',
    intakeAuthorId: 47110001,
    intakeNote: null,
    handoverDate: null,
    handoverAuthorId: null,
    handoverNote: null,
    photoPath: 'photos/2026-12/fixture.jpg',
    createdAt: '2026-12-01T10:00:00.000Z',
    deletedAt: null,
    intakeAuthorName: 'Тест Участник',
    handoverAuthorName: null,
    ...overrides,
  };
}

const JOINS = { projectName: 'Проект А', mediaTypeName: 'диск' };

describe('buildReceiptCardDetailView', () => {
  it('shows the status «В наличии» for a card with an intake date and no handover date', () => {
    const view = buildReceiptCardDetailView(makeCard(), JOINS);

    expect(view.statusLabel).toBe(IN_STOCK_STATUS_LABEL);
    expect(view.intakeDateLine).toBe('2026-12-01');
    expect(view.intakeAuthorLine).toBe('Тест Участник');
    // No handover yet: the handover facts are absent, shown as «—».
    expect(view.handoverDateLine).toBe('—');
    expect(view.handoverAuthorLine).toBe('—');
    expect(view.handoverNoteLine).toBe('—');
    expect(view.isDeleted).toBe(false);
  });

  it('shows the status «Отдан заказчику» with the handover date and author', () => {
    const view = buildReceiptCardDetailView(
      makeCard({
        handoverDate: '2026-12-10',
        handoverAuthorId: 47110002,
        handoverAuthorName: 'Нина (@nina)',
        handoverNote: 'забрали со съёмки',
      }),
      JOINS,
    );

    expect(view.statusLabel).toBe(HANDED_OVER_STATUS_LABEL);
    expect(view.handoverDateLine).toBe('2026-12-10');
    expect(view.handoverAuthorLine).toBe('Нина (@nina)');
    expect(view.handoverNoteLine).toBe('забрали со съёмки');
  });

  it('shows an own-media card with no intake facts and the status «Отдан заказчику»', () => {
    // «Свои носители» are born handed over: no intake date, no intake
    // author; the submitting member is the handover author.
    const view = buildReceiptCardDetailView(
      makeCard({
        kind: 'own_media',
        naming: null,
        intakeDate: null,
        intakeAuthorId: null,
        intakeAuthorName: null,
        handoverDate: '2026-12-10',
        handoverAuthorId: 47110001,
        handoverAuthorName: 'Тест Участник',
      }),
      JOINS,
    );

    expect(view.statusLabel).toBe(HANDED_OVER_STATUS_LABEL);
    expect(view.intakeDateLine).toBe('—');
    expect(view.intakeAuthorLine).toBe('—');
    expect(view.intakeNoteLine).toBe('—');
    expect(view.handoverDateLine).toBe('2026-12-10');
  });

  it('marks a soft-deleted card and keeps its derived status', () => {
    const view = buildReceiptCardDetailView(
      makeCard({ deletedAt: '2026-12-05T09:00:00.000Z' }),
      JOINS,
    );

    expect(view.isDeleted).toBe(true);
    // The deletion does not change the date-derived status; the marker
    // is a separate fact (the screen shows it next to the title).
    expect(view.statusLabel).toBe(IN_STOCK_STATUS_LABEL);
  });

  it('titles the card with the именование when it has one, otherwise «<тип> · <количество> шт.»', () => {
    const withoutNaming = buildReceiptCardDetailView(makeCard(), JOINS);
    expect(withoutNaming.titleLine).toBe('диск · 3 шт.');

    const withNaming = buildReceiptCardDetailView(makeCard({ naming: 'именование заказчика' }), JOINS);
    expect(withNaming.titleLine).toBe('именование заказчика');
    // The именование field shows the same text; the fallback fields
    // stay available for the other rows.
    expect(withNaming.namingLine).toBe('именование заказчика');
    expect(withoutNaming.namingLine).toBe('—');
  });

  it('carries the справочник joins and the quantity into their fields', () => {
    const view = buildReceiptCardDetailView(makeCard({ quantity: 12 }), JOINS);

    expect(view.typeLine).toBe('диск');
    expect(view.quantityLine).toBe('12 шт.');
    expect(view.projectLine).toBe('Проект А');
  });

  it('rejects a business date that is not a valid calendar date', () => {
    // formatBusinessDate rejects it — a server contract breach; the
    // screens surface contract breaches as exceptions, not silent text.
    expect(() => buildReceiptCardDetailView(makeCard({ intakeDate: '2026-02-30' }), JOINS)).toThrow(RangeError);
  });

  it('rejects a card from which no status can be derived', () => {
    // Neither date: unreachable while the data model holds (an intake
    // always carries an intake date, own media always a handover date);
    // a card without both is a contract breach, not a silent status.
    expect(() =>
      buildReceiptCardDetailView(makeCard({ intakeDate: null, handoverDate: null }), JOINS),
    ).toThrow(RangeError);
  });
});