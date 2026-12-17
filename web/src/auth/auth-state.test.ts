import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/api-client.js';
import { mapAuthFailureToState, mapThrownAuthFailureToState } from './auth-state.js';

/**
 * The auth bootstrap of the mini app (issue #40) turns every API failure
 * into exactly one user-facing state. These tests pin the contract from
 * docs/acceptance-telegram-contour and the auth-and-tg exploration notes.
 *
 * The mapping is driven by the HTTP status, because the server's auth
 * chain answers each status for exactly one condition on the bootstrap
 * call (GET /api/me):
 *
 * - 403 not_a_chat_member is a STANDING condition → «доступ запрещён»;
 * - 401 expired_init_data / invalid_init_data / unauthenticated means the
 *   session must be refreshed by re-opening the mini app from the bot
 *   link → session-expired;
 * - 503 membership_check_failed is a TRANSIENT failure → retry, and it
 *   must never be shown as «доступ запрещён»;
 * - any other status is an unknown error with a retry;
 * - a thrown value that is not an ApiError (fetch rejected before any
 *   response) is a network failure with a retry.
 *
 * The error codes travel with the ApiError for logging; the status is the
 * discriminator the screens render on.
 */
describe('mapAuthFailureToState', () => {
  it('maps 403 (not_a_chat_member) to the standing access-forbidden state', () => {
    expect(mapAuthFailureToState(403)).toBe('access-forbidden');
  });

  it('maps 401 (expired/invalid/unauthenticated) to the session-expired state', () => {
    expect(mapAuthFailureToState(401)).toBe('session-expired');
  });

  it('maps 503 (membership_check_failed) to the retryable transient state', () => {
    expect(mapAuthFailureToState(503)).toBe('transient-failure');
  });

  it('never folds the transient 503 into the standing access-forbidden state', () => {
    // The asymmetry matters for the UI copy: retry helps on 503, not on 403.
    expect(mapAuthFailureToState(503)).not.toBe('access-forbidden');
  });

  it('maps unexpected statuses to the unknown-error state', () => {
    expect(mapAuthFailureToState(500)).toBe('unknown-error');
    expect(mapAuthFailureToState(404)).toBe('unknown-error');
    expect(mapAuthFailureToState(400)).toBe('unknown-error');
  });
});

/**
 * The gate catches whatever the fetch throws. A network failure (device
 * offline, server down) never produces an ApiError: fetch rejects with a
 * TypeError before any response exists, so the real cause is the
 * connection — the copy must not blame the chat-membership check the way
 * the 503 membership_check_failed copy does (spec review finding W2).
 */
describe('mapThrownAuthFailureToState', () => {
  it('maps a thrown network failure (fetch threw before any response) to the network state', () => {
    expect(mapThrownAuthFailureToState(new TypeError('Failed to fetch'))).toBe('network-failure');
  });

  it('maps an ApiError to the state its status maps to', () => {
    expect(
      mapThrownAuthFailureToState(new ApiError(503, 'membership_check_failed', 'server message')),
    ).toBe('transient-failure');
    expect(
      mapThrownAuthFailureToState(new ApiError(403, 'not_a_chat_member', 'server message')),
    ).toBe('access-forbidden');
    expect(
      mapThrownAuthFailureToState(new ApiError(401, 'expired_init_data', 'server message')),
    ).toBe('session-expired');
  });
});