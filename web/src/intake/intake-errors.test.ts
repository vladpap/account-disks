import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/api-client.js';
import { mapIntakeFailureToMessage, messageForValidationDetail } from './intake-errors.js';

/**
 * Story 25 (issue #45): rejected actions surface as human Russian text.
 * The server answers with stable machine codes and English messages
 * (server/src/error-handler.ts); this pure mapping turns them into the
 * Russian copy the intake sheet shows — never the English text, and never
 * a promise of chat delivery (the outbox is async, решение #18).
 */

/** Builds an ApiError the way the client throws them. */
function apiError(
  status: number,
  code: string,
  details?: ReadonlyArray<{ path: string; message: string }>,
): ApiError {
  return new ApiError(status, code, 'server message', details);
}

describe('mapIntakeFailureToMessage', () => {
  it('explains a missing photo in human Russian', () => {
    const message = mapIntakeFailureToMessage(apiError(400, 'photo_required'));
    expect(message).toContain('фото');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('explains an oversized photo with the 10 MB limit', () => {
    const message = mapIntakeFailureToMessage(apiError(413, 'photo_too_large'));
    expect(message).toContain('10');
  });

  it('explains an unsupported photo format with the accepted formats', () => {
    const message = mapIntakeFailureToMessage(apiError(400, 'photo_unsupported_type'));
    expect(message).toContain('JPEG');
    expect(message).toContain('PNG');
  });

  it('hints at choosing the existing project on a duplicate name', () => {
    const message = mapIntakeFailureToMessage(apiError(409, 'duplicate_project_name'));
    expect(message).toContain('уже существует');
    expect(message).toContain('выберите');
  });

  it('translates the quantity rule of validation_failed', () => {
    const message = mapIntakeFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'quantity', message: 'Quantity must be at least 1' },
      ]),
    );
    expect(message).toContain('Количество');
    expect(message).toContain('1');
  });

  it('translates the missing media type rule of validation_failed', () => {
    const message = mapIntakeFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'mediaTypeId', message: 'Media type is required' },
      ]),
    );
    expect(message).toContain('тип носителя');
  });

  it('translates the exactly-one-project refine rule of validation_failed', () => {
    // The server's refine carries no field path (empty string).
    const message = mapIntakeFailureToMessage(
      apiError(400, 'validation_failed', [{ path: '', message: 'Provide exactly one' }]),
    );
    expect(message).toContain('проект');
  });

  it('joins several field details into one message', () => {
    const message = mapIntakeFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'quantity', message: 'Quantity must be at least 1' },
        { path: 'mediaTypeId', message: 'Media type is required' },
      ]),
    );
    expect(message).toContain('Количество');
    expect(message).toContain('тип носителя');
  });

  it('falls back to a generic check-forms message without details', () => {
    const message = mapIntakeFailureToMessage(apiError(400, 'validation_failed'));
    expect(message.length).toBeGreaterThan(0);
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('explains an unknown project reference', () => {
    const message = mapIntakeFailureToMessage(apiError(400, 'project_not_found'));
    expect(message).toContain('проект');
  });

  it('explains an unknown media type reference', () => {
    const message = mapIntakeFailureToMessage(apiError(400, 'media_type_not_found'));
    expect(message).toContain('ип');
  });

  it('explains a blank project name', () => {
    const message = mapIntakeFailureToMessage(apiError(400, 'invalid_project_name'));
    expect(message).toContain('азвание проекта');
    expect(message).toContain('пустым');
  });

  it('explains a session that expired mid-form', () => {
    const message = mapIntakeFailureToMessage(apiError(401, 'expired_init_data'));
    expect(message).toContain('Telegram');
  });

  it('shows the standing access state for a 403', () => {
    const message = mapIntakeFailureToMessage(apiError(403, 'not_a_chat_member'));
    expect(message).toBe('Доступ запрещён');
  });

  it('treats a transient 503 as retryable', () => {
    const message = mapIntakeFailureToMessage(apiError(503, 'membership_check_failed'));
    expect(message).toContain('повторите');
  });

  it('treats a network failure (fetch threw) as retryable', () => {
    // A network failure never produces an ApiError: fetch rejects with a
    // TypeError before any response exists.
    const message = mapIntakeFailureToMessage(new TypeError('Failed to fetch'));
    expect(message).toContain('сети');
    expect(message).toContain('повторите');
  });

  it('falls back to a generic retry message for unknown codes', () => {
    const message = mapIntakeFailureToMessage(apiError(500, 'internal_error'));
    expect(message).toContain('повторите');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('never promises chat delivery in any mapped message', () => {
    const failures: unknown[] = [
      apiError(400, 'photo_required'),
      apiError(409, 'duplicate_project_name'),
      apiError(400, 'validation_failed'),
      apiError(500, 'internal_error'),
      new TypeError('Failed to fetch'),
    ];
    for (const failure of failures) {
      expect(mapIntakeFailureToMessage(failure)).not.toContain('чат');
    }
  });
});

describe('messageForValidationDetail', () => {
  it('gives the quantity rule its own wording', () => {
    expect(messageForValidationDetail('quantity')).toContain('Количество');
  });

  it('gives the exactly-one-project rule its own wording', () => {
    expect(messageForValidationDetail('')).toContain('проект');
  });

  it('degrades an unknown path to the generic check-forms line', () => {
    const message = messageForValidationDetail('someNewServerField');
    expect(message).toContain('формы');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });
});