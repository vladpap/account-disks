import {
  mapFailureToMessage,
  type FailureCopy,
} from '../../api/failure-copy.js';

/**
 * The failure copy of the system-status screen (ticket #57).
 *
 * The notifications read can fail — role (403), session (401), outage
 * (503), server error (500), or a network throw — and the screen must
 * never leak the server's English envelope text. The read has no
 * form-level rule codes of its own (unlike the intake or correction
 * forms), so the record stays minimal: the shared skeleton already
 * maps the status fallbacks (401/403/503) and the network failure, and
 * this module contributes the screen's own generic wording for
 * everything else.
 */

/** The copy record the shared skeleton parameterizes on (FailureCopy). */
export const SYSTEM_STATUS_FAILURE_COPY: FailureCopy = {
  // No rule codes of its own: the endpoint answers only role, session,
  // and outage failures, all covered by the skeleton's status fallbacks.
  messagesByCode: {},
  // A read has no form fields, so no validation detail paths exist.
  messagesByValidationPath: {},
  /** Fallback for any ApiError without a known mapping (e.g. 500). */
  genericFailureMessage: 'Не удалось загрузить статус уведомлений — повторите попытку',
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