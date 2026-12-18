import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/api-client.js';
import { mapReferenceDataFailureToMessage } from './reference-data-errors.js';

/**
 * Issue #54: справочник rejections surface as human Russian text.
 * The server answers with stable machine codes and English messages
 * (server/src/error-handler.ts); this pure mapping turns them into the
 * Russian copy the screen shows — never the English text. The pattern
 * mirrors intake/intake-errors.test.ts (issue #45, story 25).
 */

/** Builds an ApiError the way the client throws them. */
function apiError(
  status: number,
  code: string,
  details?: ReadonlyArray<{ path: string; message: string }>,
): ApiError {
  return new ApiError(status, code, 'server message', details);
}

describe('mapReferenceDataFailureToMessage', () => {
  it('explains a duplicate project name in human Russian', () => {
    const message = mapReferenceDataFailureToMessage(apiError(409, 'duplicate_project_name'));
    expect(message).toContain('уже существует');
    expect(message).toContain('название');
  });

  it('explains a duplicate media type name in human Russian', () => {
    const message = mapReferenceDataFailureToMessage(apiError(409, 'duplicate_media_type_name'));
    expect(message).toContain('уже существует');
    expect(message).toContain('носителя');
  });

  it('explains an empty project name in human Russian', () => {
    const message = mapReferenceDataFailureToMessage(apiError(400, 'invalid_project_name'));
    expect(message).toContain('пустым');
  });

  it('explains an empty media type name in human Russian', () => {
    const message = mapReferenceDataFailureToMessage(apiError(400, 'invalid_media_type_name'));
    expect(message).toContain('пустым');
    expect(message).toContain('носителя');
  });

  it('explains a missing project on rename as Russian, not the 404 English text', () => {
    const message = mapReferenceDataFailureToMessage(apiError(404, 'project_not_found'));
    expect(message).toContain('не найден');
  });

  it('explains a missing media type on rename as Russian', () => {
    const message = mapReferenceDataFailureToMessage(apiError(404, 'media_type_not_found'));
    expect(message).toContain('не найден');
  });

  it('translates the name rule of validation_failed', () => {
    const message = mapReferenceDataFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'name', message: 'String must contain at least 1 character(s)' },
      ]),
    );
    expect(message).toContain('название');
  });

  it('falls back to the check-forms line when validation_failed has no details', () => {
    const message = mapReferenceDataFailureToMessage(apiError(400, 'validation_failed'));
    expect(message).toBe('Проверьте правильность заполнения полей формы');
  });

  it('falls back to the generic save copy for an unknown code', () => {
    const message = mapReferenceDataFailureToMessage(apiError(500, 'internal_error'));
    expect(message).toContain('повторите попытку');
  });

  it('answers the standing access state on 403', () => {
    const message = mapReferenceDataFailureToMessage(apiError(403, 'forbidden'));
    expect(message).toBe('Доступ запрещён');
  });

  it('answers a network failure with the retry copy', () => {
    const message = mapReferenceDataFailureToMessage(new TypeError('Failed to fetch'));
    expect(message).toContain('Сбой сети');
  });

  it('never shows the server English text', () => {
    const failures = [
      apiError(409, 'duplicate_project_name'),
      apiError(409, 'duplicate_media_type_name'),
      apiError(400, 'invalid_project_name'),
      apiError(400, 'invalid_media_type_name'),
      apiError(404, 'project_not_found'),
      apiError(404, 'media_type_not_found'),
      apiError(400, 'validation_failed', [
        { path: 'name', message: 'String must contain at least 1 character(s)' },
      ]),
    ];
    for (const failure of failures) {
      expect(mapReferenceDataFailureToMessage(failure)).not.toMatch(/[a-zA-Z]{4,}/);
    }
  });
});