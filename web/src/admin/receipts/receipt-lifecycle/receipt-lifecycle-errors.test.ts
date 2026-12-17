import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../api/api-client.js';
import { mapReceiptLifecycleFailureToMessage } from './receipt-lifecycle-errors.js';

/**
 * Ticket #52 (spec #20), acceptance criterion «Ошибки — человеческим
 * текстом»: the delete and restore failures surface as human Russian
 * text. The server answers with stable machine codes and English
 * messages (server/src/error-handler.ts); this pure mapping turns them
 * into the Russian copy the card screen shows — never the English text.
 *
 * The lifecycle rule set:
 * - already_deleted: a delete of a card that is already deleted (a
 *   stale screen double-clicked delete);
 * - card_not_deleted: a restore of a card that is not deleted (a stale
 *   screen still offers restore);
 * - receipt_not_found: the card is gone from the system;
 * - plus the auth/outage/network cascades every form shares
 *   (failure-copy.ts): 401 session, 403 access, 503 transient, network.
 *
 * Terminology follows GLOSSARY.md: the deletion is soft — no message
 * may promise «безвозвратно» or hard-delete wording, and the journal
 * is never called «лог» or «аудит».
 */

/** Builds an ApiError the way the client throws them. */
function apiError(status: number, code: string): ApiError {
  return new ApiError(status, code, 'server message');
}

describe('mapReceiptLifecycleFailureToMessage', () => {
  it('explains a delete of an already deleted card', () => {
    // Pinned acceptance criterion: the 409 already_deleted answer of
    // DELETE /api/receipts/:id becomes human text, not the English
    // server message.
    const message = mapReceiptLifecycleFailureToMessage(apiError(409, 'already_deleted'));
    expect(message).toContain('уже удалена');
    expect(message).not.toMatch(/already_deleted/);
  });

  it('explains a restore of a card that is not deleted', () => {
    const message = mapReceiptLifecycleFailureToMessage(apiError(409, 'card_not_deleted'));
    expect(message).toContain('не удалена');
    expect(message).not.toMatch(/card_not_deleted/);
  });

  it('explains a lifecycle action on a missing card', () => {
    const message = mapReceiptLifecycleFailureToMessage(apiError(404, 'receipt_not_found'));
    expect(message).toMatch(/[Кк]арточка не найдена/);
  });

  it('explains a session that expired mid-screen', () => {
    const message = mapReceiptLifecycleFailureToMessage(apiError(401, 'unauthenticated'));
    expect(message).toContain('Telegram');
  });

  it('shows the standing access state for a 403', () => {
    // A participant bypassing the interface still meets the server's
    // role guard (requireAdmin); the action shows the standing copy.
    const message = mapReceiptLifecycleFailureToMessage(apiError(403, 'forbidden'));
    expect(message).toBe('Доступ запрещён');
  });

  it('treats a transient 503 as retryable', () => {
    const message = mapReceiptLifecycleFailureToMessage(apiError(503, 'database_unavailable'));
    expect(message).toContain('повторите');
  });

  it('treats a network failure (fetch threw) as retryable', () => {
    // A network failure never produces an ApiError: fetch rejects with a
    // TypeError before any response exists.
    const message = mapReceiptLifecycleFailureToMessage(new TypeError('Failed to fetch'));
    expect(message).toContain('сети');
    expect(message).toContain('повторите');
  });

  it('falls back to a generic retry message for unknown codes', () => {
    const message = mapReceiptLifecycleFailureToMessage(apiError(500, 'internal_error'));
    expect(message).toContain('повторите');
    expect(message).not.toMatch(/[a-zA-Z]{4,}/);
  });

  it('never leaks forbidden wording in any mapped message', () => {
    // GLOSSARY.md: the deletion is soft — no «безвозвратно» or
    // hard-delete promise; the journal is never «лог» or «аудит».
    const failures: unknown[] = [
      apiError(409, 'already_deleted'),
      apiError(409, 'card_not_deleted'),
      apiError(404, 'receipt_not_found'),
      apiError(401, 'unauthenticated'),
      apiError(403, 'forbidden'),
      apiError(503, 'database_unavailable'),
      apiError(500, 'internal_error'),
      new TypeError('Failed to fetch'),
    ];
    for (const failure of failures) {
      const message = mapReceiptLifecycleFailureToMessage(failure);
      expect(message).not.toMatch(/безвозвратно/i);
      expect(message).not.toMatch(/уничтож/i);
      expect(message).not.toMatch(/лог|аудит/i);
    }
  });
});