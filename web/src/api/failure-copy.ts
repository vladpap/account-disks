import { ApiError, type ApiErrorDetail } from './api-client.js';

/**
 * The shared failure-copy skeleton of the form sheets (spec #19,
 * story 25).
 *
 * The three form sheets (intake, own-media, handover) answer rejected
 * actions with the same structure: the server replies with stable
 * machine codes and English messages (server/src/error-handler.ts),
 * and every failure becomes human Russian copy — a network failure
 * (fetch itself threw, no ApiError) included. The skeleton lives here
 * once; each form module keeps only its own records:
 *
 * - messagesByCode: the form's own machine codes;
 * - messagesByValidationPath: the form's own validation detail paths;
 * - genericFailureMessage: the fallback for unknown ApiErrors.
 *
 * Two rules bind every message: terminology follows GLOSSARY.md, and
 * no message may promise chat delivery — the outbox is async and its
 * delivery is not tracked (решение #18); only the card save is
 * confirmed. The server's English text is for developers only and is
 * never shown.
 */

/** Generic network failure copy; retryable by nature. */
export const NETWORK_FAILURE_MESSAGE = 'Сбой сети — проверьте подключение и повторите попытку';

/** Session copy: a fresh credential arrives only with a new launch. */
const SESSION_EXPIRED_MESSAGE = 'Сессия истекла — откройте мини-приложение заново из Telegram';

/** The standing access state (GLOSSARY-adjacent UI state of ticket #40). */
const ACCESS_FORBIDDEN_MESSAGE = 'Доступ запрещён';

/** Transient server-side failure copy; retry is meaningful. */
const TRANSIENT_FAILURE_MESSAGE = 'Временный сбой — повторите попытку позже';

/** Generic check-forms copy when validation_failed carries no details. */
const CHECK_FORMS_MESSAGE = 'Проверьте правильность заполнения полей формы';

/** The per-form copy records the shared skeleton parameterizes on. */
export interface FailureCopy {
  /** Machine code → Russian message for the form's own rule set. */
  readonly messagesByCode: Readonly<Record<string, string>>;
  /** Validation detail path → Russian wording ('' = the form-level rule). */
  readonly messagesByValidationPath: Readonly<Record<string, string>>;
  /** Fallback copy for any ApiError without a known mapping. */
  readonly genericFailureMessage: string;
}

/**
 * Maps a thrown submission failure to the Russian message a sheet shows.
 *
 * @param failure The thrown value: an ApiError from the client (status,
 *   code, envelope details) or anything else — a network failure arrives
 *   as a TypeError because fetch rejected before any response.
 * @param copy The form's own copy records (see FailureCopy).
 * @returns The human Russian message; never the server's English text.
 */
export function mapFailureToMessage(failure: unknown, copy: FailureCopy): string {
  if (failure instanceof ApiError) {
    return messageForApiError(failure, copy);
  }
  // A network failure: fetch threw before any response arrived. Retry is
  // meaningful, so the copy says so (mirrors the 503 treatment).
  return NETWORK_FAILURE_MESSAGE;
}

/**
 * Maps one ApiError to its Russian message.
 *
 * The code decides first; validation_failed additionally reads the
 * envelope's per-field details, because the same code covers many field
 * rules and only the details tell which field failed.
 *
 * @param error The failure thrown by the API client.
 * @param copy The form's own copy records.
 * @returns The Russian message for this failure.
 */
function messageForApiError(error: ApiError, copy: FailureCopy): string {
  if (error.code === 'validation_failed') {
    return messageForValidationFailed(error.details, copy);
  }
  const messageForCode = copy.messagesByCode[error.code];
  if (messageForCode !== undefined) {
    return messageForCode;
  }
  // Auth and outage codes can reach the form when the session changes
  // mid-fill; the auth gate owns the launch-time states, the form must
  // still never leak the English envelope text.
  if (error.status === 401) {
    return SESSION_EXPIRED_MESSAGE;
  }
  if (error.status === 403) {
    return ACCESS_FORBIDDEN_MESSAGE;
  }
  if (error.status === 503) {
    return TRANSIENT_FAILURE_MESSAGE;
  }
  return copy.genericFailureMessage;
}

/**
 * Builds the Russian message for a validation_failed failure from the
 * envelope's per-field details.
 *
 * Known paths get the rule's own Russian wording (the server's detail
 * messages are English and never shown); an unknown path degrades to the
 * generic check-forms line so a future server detail never renders as
 * raw English. Several details join into one message.
 *
 * @param details The envelope details, undefined when absent.
 * @param copy The form's own copy records.
 * @returns The Russian message.
 */
function messageForValidationFailed(
  details: ReadonlyArray<ApiErrorDetail> | undefined,
  copy: FailureCopy,
): string {
  if (details === undefined || details.length === 0) {
    return CHECK_FORMS_MESSAGE;
  }
  const parts: string[] = [];
  for (const detail of details) {
    parts.push(messageForValidationPath(detail.path, copy));
  }
  return parts.join('; ');
}

/**
 * One validation detail path → its Russian wording.
 *
 * The form modules export their own wrappers so the sheet can also mark
 * a single field's status before the request goes out: client-side zod
 * issues carry the same field paths.
 *
 * @param path The dot-separated field path ('' for a form-level rule).
 * @param copy The form's own copy records.
 * @returns The Russian wording for this path; the generic check-forms
 *   line for anything unknown.
 */
export function messageForValidationPath(path: string, copy: FailureCopy): string {
  return copy.messagesByValidationPath[path] ?? CHECK_FORMS_MESSAGE;
}