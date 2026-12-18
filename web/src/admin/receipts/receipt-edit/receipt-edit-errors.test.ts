import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../api/api-client.js';
import { mapReceiptEditFailureToMessage, messageForReceiptEditValidation } from './receipt-edit-errors.js';

/**
 * Story «Ошибки валидации — человеческим текстом» (spec #20, ticket
 * #51): the correction form's failures become human Russian copy
 * through its own FailureCopy record feeding the shared skeleton
 * (web/src/api/failure-copy.ts). The server answers with stable machine
 * codes and English messages (server/src/error-handler.ts); the English
 * text is for developers only.
 *
 * The codes the correction endpoint can answer (mirrored from
 * server/test/receipts-edit.test.ts): validation_failed (per-field
 * details, form-level refine, and the own-media shape guard without
 * details), media_type_not_found and project_not_found (400),
 * receipt_not_found (404), forbidden (403, the skeleton's status
 * fallback), unauthenticated (401, the skeleton's session copy).
 */

/** Builds an ApiError the way the client throws them. */
function apiError(
  status: number,
  code: string,
  details?: ReadonlyArray<{ path: string; message: string }>,
): ApiError {
  return new ApiError(status, code, 'server message', details);
}

describe('mapReceiptEditFailureToMessage', () => {
  it('explains a missing card (404 receipt_not_found)', () => {
    const message = mapReceiptEditFailureToMessage(apiError(404, 'receipt_not_found'));
    expect(message).toContain('Карточка не найдена');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('explains an unknown media type reference (400)', () => {
    const message = mapReceiptEditFailureToMessage(apiError(400, 'media_type_not_found'));
    expect(message).toContain('Тип носителя не найден');
  });

  it('explains an unknown project reference (400)', () => {
    const message = mapReceiptEditFailureToMessage(apiError(400, 'project_not_found'));
    expect(message).toContain('Проект не найден');
  });

  it('translates the quantity rule of validation_failed', () => {
    const message = mapReceiptEditFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'quantity', message: 'Quantity must be at least 1' },
      ]),
    );
    expect(message).toContain('Количество');
    expect(message).toContain('1');
  });

  it('translates the reference-field rules of validation_failed', () => {
    const message = mapReceiptEditFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'mediaTypeId', message: 'Invalid input: expected int, received nan' },
        { path: 'projectId', message: 'Invalid input: expected int, received nan' },
      ]),
    );
    expect(message).toContain('тип носителя');
    expect(message).toContain('проект');
  });

  it('translates the date rules of validation_failed', () => {
    const message = mapReceiptEditFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'intakeDate', message: 'Invalid date' },
        { path: 'handoverDate', message: 'Invalid date' },
      ]),
    );
    expect(message).toContain('Дата поступления');
    expect(message).toContain('Дата отдачи');
  });

  it('translates the text-field rules of validation_failed', () => {
    const message = mapReceiptEditFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'naming', message: 'Invalid input: expected string' },
        { path: 'intakeNote', message: 'Invalid input: expected string' },
        { path: 'handoverNote', message: 'Invalid input: expected string' },
      ]),
    );
    expect(message).toContain('Именование');
    expect(message).toContain('Заметка поступления');
    expect(message).toContain('Заметка отдачи');
  });

  it('translates the form-level at-least-one-field rule (empty path)', () => {
    // The server's refine carries no field path (empty string).
    const message = mapReceiptEditFailureToMessage(
      apiError(400, 'validation_failed', [{ path: '', message: 'Provide at least one card field' }]),
    );
    expect(message.length).toBeGreaterThan(0);
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('falls back to the generic check line without details — the own-media shape guard', () => {
    // The shape guard throws an HttpError without per-field details.
    const message = mapReceiptEditFailureToMessage(apiError(400, 'validation_failed'));
    expect(message.length).toBeGreaterThan(0);
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('degrades an unknown validation path to the generic check line', () => {
    const message = mapReceiptEditFailureToMessage(
      apiError(400, 'validation_failed', [{ path: 'kind', message: 'Unrecognized key' }]),
    );
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('falls back to the generic message for an unknown code', () => {
    const message = mapReceiptEditFailureToMessage(apiError(400, 'some_future_code'));
    expect(message).toContain('исправлени');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('maps 403 forbidden to the access copy (skeleton fallback)', () => {
    const message = mapReceiptEditFailureToMessage(apiError(403, 'forbidden'));
    expect(message).toBe('Доступ запрещён');
  });

  it('maps a network failure (non-ApiError) to the network copy', () => {
    // fetch itself threw before any response: a TypeError.
    const message = mapReceiptEditFailureToMessage(new TypeError('Failed to fetch'));
    expect(message).toContain('Сбой сети');
  });
});

describe('messageForReceiptEditValidation', () => {
  it('gives every editable field its own Russian wording', () => {
    for (const path of [
      'mediaTypeId',
      'quantity',
      'projectId',
      'naming',
      'intakeDate',
      'intakeNote',
      'handoverDate',
      'handoverNote',
    ]) {
      const message = messageForReceiptEditValidation(path);
      expect(message.length).toBeGreaterThan(0);
      expect(message).not.toMatch(/[a-zA-Z]{4,}/);
    }
  });

  it('gives the form-level rule its own wording', () => {
    expect(messageForReceiptEditValidation('').length).toBeGreaterThan(0);
  });
});