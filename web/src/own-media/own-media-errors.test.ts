import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/api-client.js';
import {
  mapOwnMediaFailureToMessage,
  messageForOwnMediaValidationDetail,
} from './own-media-errors.js';

/**
 * Story 25 (issue #46): rejected own-media actions surface as human
 * Russian text. The server answers with stable machine codes and English
 * messages (server/src/error-handler.ts); this pure mapping turns them
 * into the Russian copy the own-media sheet shows — never the English
 * text, and never a promise of chat delivery (the outbox is async,
 * решение #18).
 *
 * The own-media rule set differs from the intake one: the photo is
 * OPTIONAL (story 24, решение #7), so photo_required never appears, and
 * the form never creates a project, so duplicate_project_name and
 * invalid_project_name cannot appear either.
 */

/** Builds an ApiError the way the client throws them. */
function apiError(
  status: number,
  code: string,
  details?: ReadonlyArray<{ path: string; message: string }>,
): ApiError {
  return new ApiError(status, code, 'server message', details);
}

describe('mapOwnMediaFailureToMessage', () => {
  it('explains an oversized photo with the 10 MB limit', () => {
    const message = mapOwnMediaFailureToMessage(apiError(413, 'photo_too_large'));
    expect(message).toContain('10');
  });

  it('explains an unsupported photo format with the accepted formats', () => {
    const message = mapOwnMediaFailureToMessage(apiError(400, 'photo_unsupported_type'));
    expect(message).toContain('JPEG');
    expect(message).toContain('PNG');
  });

  it('explains an unknown project reference', () => {
    const message = mapOwnMediaFailureToMessage(apiError(400, 'project_not_found'));
    expect(message).toContain('проект');
  });

  it('explains an unknown media type reference', () => {
    const message = mapOwnMediaFailureToMessage(apiError(400, 'media_type_not_found'));
    expect(message).toContain('ип');
  });

  it('explains a non-multipart submission as retryable', () => {
    const message = mapOwnMediaFailureToMessage(apiError(415, 'unsupported_media_type'));
    expect(message).toContain('повторите');
  });

  it('translates the quantity rule of validation_failed', () => {
    const message = mapOwnMediaFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'quantity', message: 'Quantity must be at least 1' },
      ]),
    );
    expect(message).toContain('Количество');
    expect(message).toContain('1');
  });

  it('translates the missing media type rule of validation_failed', () => {
    const message = mapOwnMediaFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'mediaTypeId', message: 'Media type is required' },
      ]),
    );
    expect(message).toContain('тип носителя');
  });

  it('translates the missing project rule of validation_failed', () => {
    // Own media requires a project from the existing list; the server's
    // detail for a missing projectId carries that path.
    const message = mapOwnMediaFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'projectId', message: 'Project is required' },
      ]),
    );
    expect(message).toContain('проект');
  });

  it('translates the handover note field rule of validation_failed', () => {
    const message = mapOwnMediaFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'handoverNote', message: 'Handover note must be a string' },
      ]),
    );
    expect(message).toContain('Заметка отдачи');
  });

  it('joins several field details into one message', () => {
    const message = mapOwnMediaFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'quantity', message: 'Quantity must be at least 1' },
        { path: 'mediaTypeId', message: 'Media type is required' },
      ]),
    );
    expect(message).toContain('Количество');
    expect(message).toContain('тип носителя');
  });

  it('falls back to a generic check-forms message without details', () => {
    const message = mapOwnMediaFailureToMessage(apiError(400, 'validation_failed'));
    expect(message.length).toBeGreaterThan(0);
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('explains a session that expired mid-form', () => {
    const message = mapOwnMediaFailureToMessage(apiError(401, 'expired_init_data'));
    expect(message).toContain('Telegram');
  });

  it('shows the standing access state for a 403', () => {
    const message = mapOwnMediaFailureToMessage(apiError(403, 'not_a_chat_member'));
    expect(message).toBe('Доступ запрещён');
  });

  it('treats a transient 503 as retryable', () => {
    const message = mapOwnMediaFailureToMessage(apiError(503, 'membership_check_failed'));
    expect(message).toContain('повторите');
  });

  it('treats a network failure (fetch threw) as retryable', () => {
    // A network failure never produces an ApiError: fetch rejects with a
    // TypeError before any response exists.
    const message = mapOwnMediaFailureToMessage(new TypeError('Failed to fetch'));
    expect(message).toContain('сети');
    expect(message).toContain('повторите');
  });

  it('falls back to a generic retry message for unknown codes', () => {
    const message = mapOwnMediaFailureToMessage(apiError(500, 'internal_error'));
    expect(message).toContain('повторите');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('never promises chat delivery in any mapped message', () => {
    const failures: unknown[] = [
      apiError(413, 'photo_too_large'),
      apiError(400, 'validation_failed'),
      apiError(500, 'internal_error'),
      new TypeError('Failed to fetch'),
    ];
    for (const failure of failures) {
      expect(mapOwnMediaFailureToMessage(failure)).not.toContain('чат');
    }
  });
});

describe('messageForOwnMediaValidationDetail', () => {
  it('gives the quantity rule its own wording', () => {
    expect(messageForOwnMediaValidationDetail('quantity')).toContain('Количество');
  });

  it('gives the project rule its own wording', () => {
    expect(messageForOwnMediaValidationDetail('projectId')).toContain('проект');
  });

  it('degrades an unknown path to the generic check-forms line', () => {
    const message = messageForOwnMediaValidationDetail('someNewServerField');
    expect(message).toContain('формы');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });
});