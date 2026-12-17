import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/api-client.js';
import {
  mapAdministratorFailureToMessage,
  messageForAdministratorValidationDetail,
} from './administrators-errors.js';

/**
 * Ticket #55 (spec #20): administrator management failures surface as
 * human Russian text. The server answers with stable machine codes and
 * English messages (server/src/error-handler.ts); this pure mapping
 * turns them into the Russian copy the screen shows — never the English
 * text. Terminology follows GLOSSARY.md («администратор», never the
 * forbidden synonyms).
 *
 * The screen's own rule set is the revoke invariant and the grant form:
 * - last_administrator: the last remaining administrator cannot be
 *   revoked (the invariant of issue #20 / spec #17 story 17);
 * - not_an_administrator: a stale list asks to revoke someone who
 *   already lost the role;
 * - user_not_found: the revoke route's unknown-user 404;
 * - the grant form's two field rules (telegramUserId, firstName)
 *   inside validation_failed details;
 * - plus the auth/outage/network cases every form shares.
 */

/** Builds an ApiError the way the client throws them. */
function apiError(
  status: number,
  code: string,
  details?: ReadonlyArray<{ path: string; message: string }>,
): ApiError {
  return new ApiError(status, code, 'server message', details);
}

describe('mapAdministratorFailureToMessage', () => {
  it('explains the last-administrator invariant in human Russian text', () => {
    // The pinned acceptance criterion of ticket #55: revoking the last
    // administrator is rejected with a human text, not the English
    // server message.
    const message = mapAdministratorFailureToMessage(apiError(409, 'last_administrator'));
    expect(message).toContain('последнего администратора');
    expect(message).toContain('хотя бы один администратор');
    expect(message).not.toMatch(/last_administrator/);
  });

  it('explains a revoke of someone who already lost the role', () => {
    const message = mapAdministratorFailureToMessage(apiError(409, 'not_an_administrator'));
    expect(message).toContain('администратор');
    expect(message).toContain('обновите список');
  });

  it('explains an unknown user on revoke', () => {
    const message = mapAdministratorFailureToMessage(apiError(404, 'user_not_found'));
    expect(message).toMatch(/[Уу]частник/);
  });

  it('translates the telegramUserId rule of validation_failed', () => {
    const message = mapAdministratorFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'telegramUserId', message: 'Invalid input: expected number, received string' },
      ]),
    );
    expect(message).toContain('Telegram ID');
  });

  it('translates the firstName rule of validation_failed', () => {
    const message = mapAdministratorFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'firstName', message: 'String must contain at least 1 character(s)' },
      ]),
    );
    expect(message).toContain('Имя');
  });

  it('joins several field details into one message', () => {
    const message = mapAdministratorFailureToMessage(
      apiError(400, 'validation_failed', [
        { path: 'telegramUserId', message: 'Invalid input: expected number, received string' },
        { path: 'firstName', message: 'String must contain at least 1 character(s)' },
      ]),
    );
    expect(message).toContain('Telegram ID');
    expect(message).toContain('Имя');
  });

  it('falls back to a generic check-forms message without details', () => {
    const message = mapAdministratorFailureToMessage(apiError(400, 'validation_failed'));
    expect(message.length).toBeGreaterThan(0);
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('explains a session that expired mid-form', () => {
    const message = mapAdministratorFailureToMessage(apiError(401, 'expired_init_data'));
    expect(message).toContain('Telegram');
  });

  it('shows the standing access state for a 403', () => {
    // A participant bypassing the interface still meets the server's
    // role guard (requireAdmin); the screen shows the standing copy.
    const message = mapAdministratorFailureToMessage(apiError(403, 'forbidden'));
    expect(message).toBe('Доступ запрещён');
  });

  it('treats a transient 503 as retryable', () => {
    const message = mapAdministratorFailureToMessage(apiError(503, 'membership_check_failed'));
    expect(message).toContain('повторите');
  });

  it('treats a network failure (fetch threw) as retryable', () => {
    // A network failure never produces an ApiError: fetch rejects with a
    // TypeError before any response exists.
    const message = mapAdministratorFailureToMessage(new TypeError('Failed to fetch'));
    expect(message).toContain('сети');
    expect(message).toContain('повторите');
  });

  it('falls back to a generic retry message for unknown codes', () => {
    const message = mapAdministratorFailureToMessage(apiError(500, 'internal_error'));
    expect(message).toContain('повторите');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('never leaks the forbidden synonyms in any mapped message', () => {
    // GLOSSARY.md: «администратор» only — never «модератор», never
    // «владелец»; the journal is never called «лог» or «аудит».
    const failures: unknown[] = [
      apiError(409, 'last_administrator'),
      apiError(409, 'not_an_administrator'),
      apiError(404, 'user_not_found'),
      apiError(400, 'validation_failed'),
      apiError(500, 'internal_error'),
      new TypeError('Failed to fetch'),
    ];
    for (const failure of failures) {
      const message = mapAdministratorFailureToMessage(failure);
      expect(message).not.toMatch(/модератор/i);
      expect(message).not.toMatch(/владелец/i);
      expect(message).not.toMatch(/лог|аудит/i);
    }
  });
});

describe('messageForAdministratorValidationDetail', () => {
  it('gives the telegramUserId rule its own wording', () => {
    expect(messageForAdministratorValidationDetail('telegramUserId')).toContain('Telegram ID');
  });

  it('gives the firstName rule its own wording', () => {
    expect(messageForAdministratorValidationDetail('firstName')).toContain('Имя');
  });

  it('degrades an unknown path to the generic check-forms line', () => {
    const message = messageForAdministratorValidationDetail('someNewServerField');
    expect(message).toContain('формы');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });
});