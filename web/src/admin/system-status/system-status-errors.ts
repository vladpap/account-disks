import {
  mapFailureToMessage,
  type FailureCopy,
} from '../../api/failure-copy.js';

/**
 * The failure copy of the system-status screen (tickets #57 and #68).
 *
 * The screen's reads can fail — role (403), session (401), outage
 * (503), server error (500), or a network throw — and the screen must
 * never leak the server's English envelope text. The reads have no
 * form-level rule codes of their own (unlike the intake or correction
 * forms), so the record stays minimal: the shared skeleton already
 * maps the status fallbacks (401/403/503) and the network failure, and
 * this module contributes the screen's own generic wording for
 * everything else.
 */

/** The copy record the shared skeleton parameterizes on (FailureCopy). */
export const SYSTEM_STATUS_FAILURE_COPY: FailureCopy = {
  // No rule codes of its own: the endpoints answer only role, session,
  // and outage failures, all covered by the skeleton's status fallbacks.
  messagesByCode: {},
  // A read has no form fields, so no validation detail paths exist.
  messagesByValidationPath: {},
  /**
   * Fallback for any ApiError without a known mapping (e.g. 500). The
   * screen loads two reads (notifications and the backup mark, ticket
   * #68), so the copy names the whole system status, not just the
   * notifications.
   */
  genericFailureMessage: 'Не удалось загрузить системный статус — повторите попытку',
};

/**
 * Maps a thrown load failure to the Russian message the screen shows.
 *
 * @param failure The thrown value: an ApiError from the client or
 *   anything else — a network failure arrives as a TypeError because
 *   fetch rejected before any response.
 * @returns The human Russian message; never the server's English text.
 */
export function mapSystemStatusFailureToMessage(failure: unknown): string {
  return mapFailureToMessage(failure, SYSTEM_STATUS_FAILURE_COPY);
}