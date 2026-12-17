/**
 * Unit tests for the outbox event caption builder (issue #36).
 *
 * Decision #5 (issue #18) fixes the wording of the three chat-notification
 * events: intake («поступление»), handover («отдача»), and own-media
 * handover («свои носители»). The caption builder is a pure function, so
 * these tests pin the exact wording from the specification without any
 * database or Telegram involvement; the outbox sender
 * (src/telegram/outbox-sender.ts) consumes its result.
 */
import { describe, expect, it } from 'vitest';
import type { OutboxEvent } from '../src/db/schema.js';
import { buildOutboxEventCaption } from '../src/telegram/outbox-caption.js';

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