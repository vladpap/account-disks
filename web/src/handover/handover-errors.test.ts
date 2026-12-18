import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/api-client.js';
import {
  mapHandoverFailureToMessage,
  messageForHandoverValidationDetail,
} from './handover-errors.js';

/**
 * Story 25 (issue #44): rejected handover actions surface as human
 * Russian text. The server answers with stable machine codes and English
 * messages (server/src/error-handler.ts); this pure mapping turns them
 * into the Russian copy the handover sheet shows — never the English
 * text, and never a promise of chat delivery (the outbox is async,
 * решение #18).
 *
 * The handover rule set is the smallest of the three sheets: the body
 * has one optional field, so the mapping covers the two handover 409s
 * (already marked, not allowed), the missing-card 404, the validation
 * details of the single note field, and the auth/outage/network cases
 * every sheet shares.
 */

/** Builds an ApiError the way the client throws them. */
function apiError(
  status: number,
  code: string,
  details?: ReadonlyArray<{ path: string; message: string }>,
): ApiError {
  return new ApiError(status, code, 'server message', details);
}

describe('mapHandoverFailureToMessage', () => {
  it('explains a repeat handover mark with the glossary terms', () => {
    const message = mapHandoverFailureToMessage(apiError(409, 'handover_already_marked'));
    expect(message).toContain('уже отдана');
    expect(message).toContain('отдачи');
  });

  it('explains a handover the card does not allow', () => {
    // Own-media cards and cards without an intake date cannot be handed
    // over (server 409 handover_not_allowed); the sheet should not offer
    // the button for them, but a 409 can still arrive (stale list).
    const message = mapHandoverFailureToMessage(apiError(409, 'handover_not_allowed'));
    expect(message).toContain('отдач');
    expect(message).toContain('в наличии');
  });

  it('explains a card that vanished from the registry', () => {
    const message = mapHandoverFailureToMessage(apiError(404, 'receipt_not_found'));
    expect(message).toMatch(/[Кк]арточк/);
  });

  it('translates the note field rule of validation_failed', () => {
    const message = mapHandoverFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'handoverNote', message: 'Handover note must be a string' },
      ]),
    );
    expect(message).toContain('Заметка отдачи');
  });

  it('joins several field details into one message', () => {
    const message = mapHandoverFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'handoverNote', message: 'Handover note must be a string' },
        { path: 'someUnknownField', message: 'Unknown field rule' },
      ]),
    );
    expect(message).toContain('Заметка отдачи');
  });

  it('falls back to a generic check-forms message without details', () => {
    const message = mapHandoverFailureToMessage(apiError(400, 'validation_failed'));
    expect(message.length).toBeGreaterThan(0);
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('explains a session that expired mid-form', () => {
    const message = mapHandoverFailureToMessage(apiError(401, 'expired_init_data'));
    expect(message).toContain('Telegram');
  });

  it('shows the standing access state for a 403', () => {
    const message = mapHandoverFailureToMessage(apiError(403, 'not_a_chat_member'));
    expect(message).toBe('Доступ запрещён');
  });

  it('treats a transient 503 as retryable', () => {
    const message = mapHandoverFailureToMessage(apiError(503, 'membership_check_failed'));
    expect(message).toContain('повторите');
  });

  it('treats a network failure (fetch threw) as retryable', () => {
    // A network failure never produces an ApiError: fetch rejects with a
    // TypeError before any response exists.
    const message = mapHandoverFailureToMessage(new TypeError('Failed to fetch'));
    expect(message).toContain('сети');
    expect(message).toContain('повторите');
  });

  it('falls back to a generic retry message for unknown codes', () => {
    const message = mapHandoverFailureToMessage(apiError(500, 'internal_error'));
    expect(message).toContain('повторите');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('never promises chat delivery in any mapped message', () => {
    const failures: unknown[] = [
      apiError(409, 'handover_already_marked'),
      apiError(409, 'handover_not_allowed'),
      apiError(400, 'validation_failed'),
      apiError(500, 'internal_error'),
      new TypeError('Failed to fetch'),
    ];
    for (const failure of failures) {
      expect(mapHandoverFailureToMessage(failure)).not.toContain('чат');
    }
  });
});

describe('messageForHandoverValidationDetail', () => {
  it('gives the note rule its own wording', () => {
    expect(messageForHandoverValidationDetail('handoverNote')).toContain('Заметка отдачи');
  });

  it('degrades an unknown path to the generic check-forms line', () => {
    const message = messageForHandoverValidationDetail('someNewServerField');
    expect(message).toContain('формы');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });
});