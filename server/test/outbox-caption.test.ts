/**
 * Unit tests for the outbox caption builder (issue #36) and the
 * final-non-delivery notice (issue #37).
 *
 * Decision #5 (issue #18) fixes the wording of the three chat-notification
 * events: intake («поступление»), handover («отдача»), and own-media
 * handover («свои носители»). The product-owner decision of 17.12.2026
 * adds the final-non-delivery notice the accounting group receives when a
 * notification is finalized as `failed`. Both builders are pure functions,
 * so these tests pin the exact wording from the specification without any
 * database or Telegram involvement; the outbox sender
 * (src/telegram/outbox-sender.ts) consumes their results.
 */
import { describe, expect, it } from 'vitest';
import type { OutboxEvent } from '../src/db/schema.js';
import {
  buildOutboxEventCaption,
  buildOutboxFailureNotice,
} from '../src/telegram/outbox-caption.js';

/** Facts shared by every caption test: one project, one media type. */
const CAPTION_FACTS = { projectName: 'Ника Диджитал', mediaTypeName: 'диск' };

describe('buildOutboxEventCaption (issue #36, decision #5)', () => {
  it('builds the intake line «Поступило · проект „X“»', () => {
    expect(buildOutboxEventCaption('intake', CAPTION_FACTS)).toBe(
      'Поступило · проект „Ника Диджитал“',
    );
  });

  it('builds the handover line «Отдано · <тип> проект „X“»', () => {
    expect(buildOutboxEventCaption('handed_over', CAPTION_FACTS)).toBe(
      'Отдано · диск проект „Ника Диджитал“',
    );
  });

  it('builds the own-media line «Отданы свои носители · <тип> проект „X“»', () => {
    expect(buildOutboxEventCaption('own_media_handed_over', CAPTION_FACTS)).toBe(
      'Отданы свои носители · диск проект „Ника Диджитал“',
    );
  });

  it('throws for an event the outbox CHECK constraint should have excluded', () => {
    expect(() => buildOutboxEventCaption('bogus' as OutboxEvent, CAPTION_FACTS)).toThrow(
      /bogus/,
    );
  });
});

/** Facts shared by every failure-notice test. */
const NOTICE_FACTS = { projectName: 'Ника Диджитал', outboxId: 12, attempts: 10 };

describe('buildOutboxFailureNotice (issue #37, product-owner decision 17.12.2026)', () => {
  it('names the intake event, the project, the row, and the attempts', () => {
    expect(buildOutboxFailureNotice('intake', NOTICE_FACTS)).toBe(
      'Уведомление окончательно не доставлено: поступление, проект „Ника Диджитал“ (уведомление №12, попыток: 10). Статус: failed.',
    );
  });

  it('names the handover event with the glossary term «отдача»', () => {
    expect(buildOutboxFailureNotice('handed_over', NOTICE_FACTS)).toBe(
      'Уведомление окончательно не доставлено: отдача, проект „Ника Диджитал“ (уведомление №12, попыток: 10). Статус: failed.',
    );
  });

  it('names the own-media event with the glossary term «свои носители»', () => {
    expect(buildOutboxFailureNotice('own_media_handed_over', NOTICE_FACTS)).toBe(
      'Уведомление окончательно не доставлено: отдача своих носителей, проект „Ника Диджитал“ (уведомление №12, попыток: 10). Статус: failed.',
    );
  });
});