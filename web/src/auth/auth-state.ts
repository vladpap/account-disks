/**
 * Auth bootstrap states of the mini app (issue #40).
 *
 * The bootstrap calls GET /api/me once per launch; every failure of that
 * call maps to exactly one user-facing state here. The contract comes
 * from the server's auth chain (server/src/auth/telegram-member-resolver.ts)
 * and is pinned by auth-state.test.ts:
 *
 * - 403 not_a_chat_member is a STANDING condition: the participant is not
 *   a member of the accounting chat; retrying does not help →
 *   «доступ запрещён»;
 * - 401 expired_init_data / invalid_init_data / unauthenticated: the
 *   session credential is stale or unreadable; a fresh one arrives only
 *   with a new launch from the bot link → session-expired;
 * - 503 membership_check_failed is a TRANSIENT failure of the live
 *   membership check (fail closed, spec #18 story 13): retry is
 *   meaningful, and this state must never be shown as «доступ запрещён»;
 * - a thrown value that is not an ApiError (fetch rejected before any
 *   response — device offline, server down) is a NETWORK failure: retry
 *   is meaningful, but the cause is the connection, so the copy must not
 *   blame the chat-membership check (spec review finding W2);
 * - anything else is an unknown error with a retry.
 *
 * The mapping is pure (status + code in, state out) so it is unit-tested
 * without a DOM and the screens stay dumb renderers of the state.
 */

import { ApiError } from '../api/api-client.js';

/** The user-facing states a failed auth bootstrap can end in. */
export type AuthFailureState =
  | 'access-forbidden'
  | 'session-expired'
  | 'transient-failure'
  | 'network-failure'
  | 'unknown-error';

/**
 * Maps an API failure to the auth bootstrap state the UI shows.
 *
 * The status decides: the server's auth chain answers 403 only for the
 * standing non-member condition (not_a_chat_member), 401 only for session
 * problems (expired_init_data, invalid_init_data, unauthenticated), and
 * 503 only for the membership-check outage (membership_check_failed). An
 * unexpected status lands in 'unknown-error' so a future server code
 * never renders a wrong promise; the envelope's code travels with the
 * ApiError for logging and future refinement.
 *
 * @param status HTTP status of the failed request.
 * @returns The state the auth gate renders for this failure.
 */
export function mapAuthFailureToState(status: number): AuthFailureState {
  if (status === 403) {
    return 'access-forbidden';
  }
  if (status === 401) {
    return 'session-expired';
  }
  if (status === 503) {
    return 'transient-failure';
  }
  return 'unknown-error';
}

/**
 * Maps whatever the session check threw to the auth bootstrap state.
 *
 * The gate catches everything the fetch can reject with: an ApiError
 * carries a real HTTP answer and maps by its status, while a thrown
 * value without a response (fetch rejected before any answer arrived —
 * device offline, server down) is a network failure whose copy names the
 * connection instead of the chat-membership check (spec review finding
 * W2).
 *
 * @param failure The thrown value from the session-check request.
 * @returns The state the auth gate renders for this failure.
 */
export function mapThrownAuthFailureToState(failure: unknown): AuthFailureState {
  if (failure instanceof ApiError) {
    return mapAuthFailureToState(failure.status);
  }
  return 'network-failure';
}