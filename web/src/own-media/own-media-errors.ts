import { ApiError, type ApiErrorDetail } from '../api/api-client.js';

/**
 * Human Russian text for rejected own-media actions (issue #46, story 25).
 *
 * The own-media form follows the intake error mapping
 * (web/src/intake/intake-errors.ts) with the form's own rule set: the
 * photo is OPTIONAL (story 24, решение #7), so photo_required never
 * appears, and the form never creates a project — «свои носители не
 * привязываются к новому проекту» — so duplicate_project_name and
 * invalid_project_name cannot appear either. The server answers failures
 * with stable machine codes and English messages
 * (server/src/error-handler.ts); the English text is for developers only.
 * This pure mapping turns every failure the own-media sheet can meet into
 * the Russian copy the UI shows — a network failure (fetch itself threw,
 * no ApiError) included.
 *
 * Two rules bind every message here: terminology follows GLOSSARY.md
 * («свои носители», «заметка отдачи» — never their forbidden synonyms),
 * and no message may promise chat delivery — the outbox is async and its
 * delivery is not tracked (решение #18); only the card save is confirmed.
 */

/**
 * Maps an own-media submission failure to the Russian message the sheet shows.
 *
 * @param failure The thrown value: an ApiError from the client (status,
 *   code, envelope details) or anything else — a network failure arrives
 *   as a TypeError because fetch rejected before any response.
 * @returns The human Russian message; never the server's English text.
 */
export function mapOwnMediaFailureToMessage(failure: unknown): string {
  if (failure instanceof ApiError) {
    return messageForApiError(failure);
  }
  // A network failure: fetch threw before any response arrived. Retry is
  // meaningful, so the copy says so (mirrors the 503 treatment).
  return NETWORK_FAILURE_MESSAGE;
}

/** Generic network failure copy; retryable by nature. */
const NETWORK_FAILURE_MESSAGE = 'Сбой сети — проверьте подключение и повторите попытку';

/** Fallback copy for any failure without a known mapping. */
const GENERIC_FAILURE_MESSAGE = 'Не удалось сохранить свои носители — повторите попытку';

/** Session copy: a fresh credential arrives only with a new launch. */
const SESSION_EXPIRED_MESSAGE = 'Сессия истекла — откройте мини-приложение заново из Telegram';

/** The standing access state (GLOSSARY-adjacent UI state of ticket #40). */
const ACCESS_FORBIDDEN_MESSAGE = 'Доступ запрещён';

/** Transient server-side failure copy; retry is meaningful. */
const TRANSIENT_FAILURE_MESSAGE = 'Временный сбой — повторите попытку позже';

/** Generic check-forms copy when validation_failed carries no details. */
const CHECK_FORMS_MESSAGE = 'Проверьте правильность заполнения полей формы';

/**
 * Maps one ApiError to its Russian message.
 *
 * The code decides first; validation_failed additionally reads the
 * envelope's per-field details, because the same code covers many field
 * rules and only the details tell which field failed.
 *
 * @param error The failure thrown by the API client.
 * @returns The Russian message for this failure.
 */
function messageForApiError(error: ApiError): string {
  if (error.code === 'validation_failed') {
    return messageForValidationFailed(error.details);
  }
  const messageByCode: Record<string, string> = {
    photo_too_large: 'Фото больше 10 МБ — выберите файл поменьше или снимите новый',
    photo_unsupported_type: 'Формат не поддерживается: нужны файлы JPEG или PNG',
    project_not_found: 'Проект не найден — выберите проект из списка',
    media_type_not_found: 'Тип носителя не найден — выберите тип заново',
    unsupported_media_type: 'Не удалось отправить форму — повторите попытку',
  };
  const messageByCodeAndStatus = messageByCode[error.code];
  if (messageByCodeAndStatus !== undefined) {
    return messageByCodeAndStatus;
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
  return GENERIC_FAILURE_MESSAGE;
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
 * @returns The Russian message.
 */
function messageForValidationFailed(details: ReadonlyArray<ApiErrorDetail> | undefined): string {
  if (details === undefined || details.length === 0) {
    return CHECK_FORMS_MESSAGE;
  }
  const parts: string[] = [];
  for (const detail of details) {
    parts.push(messageForOwnMediaValidationDetail(detail.path));
  }
  return parts.join('; ');
}

/**
 * One validation detail path → its Russian wording.
 *
 * Exported so the form can also mark a single field's status before the
 * request goes out: client-side zod issues carry the same field paths.
 *
 * @param path The dot-separated field path.
 * @returns The Russian wording for this path; the generic check-forms
 *   line for anything unknown (including the empty form-level path,
 *   which own media has no rules for).
 */
export function messageForOwnMediaValidationDetail(path: string): string {
  const messageByPath: Record<string, string> = {
    projectId: 'Выберите проект',
    mediaTypeId: 'Выберите тип носителя',
    quantity: 'Количество должно быть не меньше 1',
    handoverNote: 'Проверьте заполнение поля «Заметка отдачи»',
  };
  return messageByPath[path] ?? CHECK_FORMS_MESSAGE;
}