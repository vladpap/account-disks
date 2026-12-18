import {
  mapFailureToMessage,
  messageForValidationPath,
  type FailureCopy,
} from '../../../api/failure-copy.js';

/**
 * Human Russian text for rejected card corrections (issue #51,
 * spec #20 acceptance «Ошибки валидации — человеческим текстом»).
 *
 * The correction form's own copy records feed the shared failure-copy
 * skeleton (web/src/api/failure-copy.ts), which owns the network,
 * session, access, transient, and validation cascades every form
 * shares. The server answers failures with stable machine codes and
 * English messages (server/src/error-handler.ts); the English text is
 * for developers only. This pure mapping turns every failure the
 * correction form can meet into the Russian copy the UI shows.
 *
 * The code set mirrors server/test/receipts-edit.test.ts:
 * - validation_failed: per-field details (the strict body and the field
 *   rules), the form-level at-least-one-field refine (empty path), and
 *   the own-media shape guard, which carries no details;
 * - media_type_not_found and project_not_found (400): the correction
 *   points at a reference entry that is gone;
 * - receipt_not_found (404): the card itself is gone;
 * - forbidden (403) and unauthenticated (401): the skeleton's standing
 *   copies cover them.
 *
 * Terminology follows GLOSSARY.md («поступление», «отдача»,
 * «исправление», «носитель»); the English envelope text is never shown.
 */

/** The correction rule set the shared failure-copy skeleton parameterizes on. */
const RECEIPT_EDIT_FAILURE_COPY: FailureCopy = {
  messagesByCode: {
    receipt_not_found: 'Карточка не найдена — обновите экран и повторите попытку',
    media_type_not_found: 'Тип носителя не найден — выберите тип заново',
    project_not_found: 'Проект не найден — выберите проект из списка',
  },
  messagesByValidationPath: {
    // The server's at-least-one-field refine carries no field path.
    '': 'Укажите хотя бы одно поле для исправления',
    mediaTypeId: 'Выберите тип носителя',
    quantity: 'Количество должно быть не меньше 1',
    projectId: 'Выберите проект',
    naming: 'Проверьте заполнение поля «Именование»',
    intakeDate: 'Дата поступления: укажите дату в формате ГГГГ-ММ-ДД',
    intakeNote: 'Проверьте заполнение поля «Заметка поступления»',
    handoverDate: 'Дата отдачи: укажите дату в формате ГГГГ-ММ-ДД',
    handoverNote: 'Проверьте заполнение поля «Заметка отдачи»',
  },
  genericFailureMessage: 'Не удалось сохранить исправления — повторите попытку',
};

/**
 * Maps a correction failure to the Russian message the form shows.
 *
 * @param failure The thrown value: an ApiError from the client (status,
 *   code, envelope details) or anything else — a network failure arrives
 *   as a TypeError because fetch rejected before any response.
 * @returns The human Russian message; never the server's English text.
 */
export function mapReceiptEditFailureToMessage(failure: unknown): string {
  return mapFailureToMessage(failure, RECEIPT_EDIT_FAILURE_COPY);
}

/**
 * One validation detail path → its Russian wording.
 *
 * Exported so the form can mark a single field's status before the
 * request goes out: client-side zod issues carry the same field paths.
 *
 * @param path The dot-separated field path ('' for the form-level rule).
 * @returns The Russian wording for this path; the generic check-forms
 *   line for anything unknown.
 */
export function messageForReceiptEditValidation(path: string): string {
  return messageForValidationPath(path, RECEIPT_EDIT_FAILURE_COPY);
}