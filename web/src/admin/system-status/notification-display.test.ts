import { describe, expect, it } from 'vitest';
import type { SystemStatusNotification } from '../../api/types.js';
import {
  notificationCardLabel,
  notificationStatusPresentation,
  outboxEventLabel,
} from './notification-display.js';

/**
 * The display mapping of the system-status screen (ticket #57): the
 * pure seam between the API payload and the Russian rows the screen
 * renders. The event wording follows decision #5 and GLOSSARY.md
 * («поступление», «отдача», «свои носители»); the delivery statuses
 * stay the domain's own terms — GLOSSARY.md does not translate them
 * and the spec (story 21) names them pending / sent / failed.
 */

/** One fixture notification; only the fields the mapping reads are set. */
function fixtureNotification(overrides: Partial<SystemStatusNotification>): SystemStatusNotification {
  return {
    id: 1,
    event: 'intake',
    status: 'pending',
    attempts: 0,
    receiptId: 10,
    projectName: 'Проект',
    mediaTypeName: 'диск',
    createdAt: '2026-12-17T10:00:00.000Z',
    sentAt: null,
    ...overrides,
  };
}

describe('outbox event labels', () => {
  it('names every event with its GLOSSARY term', () => {
    expect(outboxEventLabel('intake')).toBe('Поступление');
    expect(outboxEventLabel('handed_over')).toBe('Отдача');
    expect(outboxEventLabel('own_media_handed_over')).toBe('Свои носители');
  });
});

describe('notification status presentations', () => {
  it('maps each delivery status to its dot variant and visible label', () => {
    // Failed is the attention state (story 21), pending the waiting
    // state, sent the delivered one; the labels stay domain terms.
    expect(notificationStatusPresentation('failed')).toEqual({
      variant: 'error',
      label: 'failed',
    });
    expect(notificationStatusPresentation('pending')).toEqual({
      variant: 'warning',
      label: 'pending',
    });
    expect(notificationStatusPresentation('sent')).toEqual({
      variant: 'success',
      label: 'sent',
    });
  });
});

describe('notification card labels', () => {
  it('identifies the card by its project and media type', () => {
    const notification = fixtureNotification({
      projectName: 'Альфа',
      mediaTypeName: 'LTO-кассета',
    });

    expect(notificationCardLabel(notification)).toBe('«Альфа» · LTO-кассета');
  });
});