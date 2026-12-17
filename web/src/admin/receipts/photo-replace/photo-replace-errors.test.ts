import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../api/api-client.js';
import { NETWORK_FAILURE_MESSAGE } from '../../../api/failure-copy.js';
import { mapPhotoReplaceFailureToMessage } from './photo-replace-errors.js';

/**
 * Ticket #56 (spec #20): a rejected photo replacement surfaces as human
 * Russian text. The server answers failures with stable machine codes and
 * English messages (server/src/routes/receipts-photo.ts,
 * server/src/error-handler.ts); the codes pinned by the server test
 * receipts-photo-replace.test.ts are photo_too_large (413),
 * photo_unsupported_type (400), photo_required (400), forbidden (403),
 * unauthenticated (401), receipt_not_found (404), and validation_failed
 * (400) for extra or duplicate photo parts. This pure mapping turns every
 * one of them into the Russian copy the sheet shows — never the English
 * text, and never a promise of chat delivery (решение #18).
 */

/** Builds an ApiError the way the client throws them. */
function apiError(
  status: number,
  code: string,
  details?: ReadonlyArray<{ path: string; message: string }>,
): ApiError {
  return new ApiError(status, code, 'server message', details);
}

describe('mapPhotoReplaceFailureToMessage', () => {
  it('explains an oversized photo with the 10 MB limit', () => {
    const message = mapPhotoReplaceFailureToMessage(apiError(413, 'photo_too_large'));
    expect(message).toContain('10');
    expect(message).toMatch(/[Фф]ото/);
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('explains an unsupported photo format with the accepted formats', () => {
    const message = mapPhotoReplaceFailureToMessage(apiError(400, 'photo_unsupported_type'));
    expect(message).toContain('JPEG');
    expect(message).toContain('PNG');
  });

  it('explains a replacement sent without a photo', () => {
    const message = mapPhotoReplaceFailureToMessage(apiError(400, 'photo_required'));
    expect(message).toContain('фото');
    expect(message).toContain('обязательно');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('explains a card that vanished before the replacement landed', () => {
    const message = mapPhotoReplaceFailureToMessage(apiError(404, 'receipt_not_found'));
    expect(message).toContain('арточка');
    expect(message).toContain('айдена');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('degrades the detail-less validation_failed to the skeleton check line', () => {
    // The replacement route raises validation_failed without details
    // (an unexpected file part, a second photo); the shared skeleton
    // answers a details-less validation_failed with its generic
    // check-forms line before any per-form record is consulted — the
    // form's own wording only applies when details carry the empty path.
    const message = mapPhotoReplaceFailureToMessage(apiError(400, 'validation_failed'));
    expect(message).toContain('Проверьте правильность');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('gives the empty validation path its photo wording', () => {
    const message = mapPhotoReplaceFailureToMessage(
      apiError(400, 'validation_failed', [{ path: '', message: 'The form carries exactly one photo' }]),
    );
    expect(message).toContain('фото');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('degrades an unknown validation path to the generic check line', () => {
    const message = mapPhotoReplaceFailureToMessage(
      apiError(400, 'validation_failed', [{ path: 'someNewServerField', message: 'Unknown' }]),
    );
    expect(message).toContain('формы');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('shows the standing access state for a 403', () => {
    const message = mapPhotoReplaceFailureToMessage(apiError(403, 'forbidden'));
    expect(message).toBe('Доступ запрещён');
  });

  it('explains a session that expired mid-form', () => {
    const message = mapPhotoReplaceFailureToMessage(apiError(401, 'unauthenticated'));
    expect(message).toContain('Telegram');
  });

  it('treats a transient 503 as retryable', () => {
    const message = mapPhotoReplaceFailureToMessage(apiError(503, 'membership_check_failed'));
    expect(message).toContain('повторите');
  });

  it('treats a network failure (fetch threw) as retryable', () => {
    // A network failure never produces an ApiError: fetch rejects with a
    // TypeError before any response exists.
    const message = mapPhotoReplaceFailureToMessage(new TypeError('Failed to fetch'));
    expect(message).toBe(NETWORK_FAILURE_MESSAGE);
  });

  it('falls back to a generic retry message for unknown codes', () => {
    const message = mapPhotoReplaceFailureToMessage(apiError(500, 'internal_error'));
    expect(message).toContain('заменить фото');
    expect(message).toContain('повторите');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('never promises chat delivery in any mapped message', () => {
    const failures: unknown[] = [
      apiError(413, 'photo_too_large'),
      apiError(400, 'photo_unsupported_type'),
      apiError(400, 'photo_required'),
      apiError(404, 'receipt_not_found'),
      apiError(400, 'validation_failed'),
      apiError(500, 'internal_error'),
      new TypeError('Failed to fetch'),
    ];
    for (const failure of failures) {
      expect(mapPhotoReplaceFailureToMessage(failure)).not.toContain('чат');
    }
  });
});