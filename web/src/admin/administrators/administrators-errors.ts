import {
  mapFailureToMessage,
  messageForValidationPath,
  type FailureCopy,
} from '../../api/failure-copy.js';

/**
 * Human Russian text for rejected administrator actions (ticket #55,
 * spec #20).
 *
 * The administrators screen's own copy records feed the shared
 * failure-copy skeleton (web/src/api/failure-copy.ts), which owns the
 * network, session, access, transient, and validation cascades every
 * form shares. The screen's own rule set is the administrator
 * management rule set:
 * - last_administrator: the revoke of the last remaining administrator —
 *   the invariant «в системе всегда остаётся хотя бы один администратор»
 *   (issue #20, spec #17 story 17), counted server-side inside the
 *   revoke transaction;
 * - not_an_administrator: a stale list asked to revoke someone who
 *   already lost the role;
 * - user_not_found: the revoke route's unknown-user answer;
 * - the grant form's two field rules (telegramUserId, firstName) arrive
 *   as validation_failed details.
 *
 * The server answers failures with stable machine codes and English
 * messages (server/src/error-handler.ts); the English text is for
 * developers only. This pure mapping turns every failure the screen can
 * meet into the Russian copy the UI shows — a network failure (fetch
 * itself threw, no ApiError) included.
 *
 * Terminology follows GLOSSARY.md («администратор», «участник» — never
 * «модератор», «владелец», «лог», «аудит»).
 */

/** The administrator screen rule set the shared skeleton parameterizes on. */
const ADMINISTRATORS_FAILURE_COPY: FailureCopy = {
  messagesByCode: {
    last_administrator:
      'Нельзя отозвать права у последнего администратора — в системе должен остаться хотя бы один администратор',
    not_an_administrator:
      'Этот участник уже не администратор — обновите список и повторите попытку',
    user_not_found: 'Участник не найден — проверьте идентификатор и повторите попытку',
  },
  messagesByValidationPath: {
    telegramUserId: 'Проверьте поле «Telegram ID» — оно должно быть положительным целым числом',
    firstName: 'Проверьте поле «Имя» — оно не может быть пустым',
  },
  genericFailureMessage: 'Не удалось обновить права администраторов — повторите попытку',
};

/**
 * Maps an administrator action failure to the Russian message the screen
 * shows.
 *
 * @param failure The thrown value: an ApiError from the client (status,
 *   code, envelope details) or anything else — a network failure arrives
 *   as a TypeError because fetch rejected before any response.
 * @returns The human Russian message; never the server's English text.
 */
export function mapAdministratorFailureToMessage(failure: unknown): string {
  return mapFailureToMessage(failure, ADMINISTRATORS_FAILURE_COPY);
}

/**
 * One validation detail path → its Russian wording.
 *
 * Exported so the grant form can also mark a field's status before the
 * request goes out: client-side zod issues carry the same field paths.
 *
 * @param path The dot-separated field path.
 * @returns The Russian wording for this path; the generic check-forms
 *   line for anything unknown.
 */
export function messageForAdministratorValidationDetail(path: string): string {
  return messageForValidationPath(path, ADMINISTRATORS_FAILURE_COPY);
}