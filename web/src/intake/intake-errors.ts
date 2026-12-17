import { mapFailureToMessage, messageForValidationPath, type FailureCopy } from '../api/failure-copy.js';

/**
 * Human Russian text for rejected intake actions (issue #45, story 25).
 *
 * The intake sheet's own copy records feed the shared failure-copy
 * skeleton (web/src/api/failure-copy.ts), which owns the network,
 * session, access, transient, and validation cascades every form sheet
 * shares. The server answers failures with stable machine codes and
 * English messages (server/src/error-handler.ts); the English text is
 * for developers only. This pure mapping turns every failure the intake
 * sheet can meet into the Russian copy the UI shows — a network failure
 * (fetch itself threw, no ApiError) included.
 *
 * Two rules bind every message here: terminology follows GLOSSARY.md
 * («поступление», «носитель» never appear as their forbidden synonyms),
 * and no message may promise chat delivery — the outbox is async and its
 * delivery is not tracked (решение #18); only the card save is confirmed.
 */

/** Copy for the exactly-one-project rule (the server refine has no path). */
const PROJECT_SELECTION_MESSAGE =
  'Укажите проект: выберите существующий или задайте название нового';

/** The intake rule set the shared failure-copy skeleton parameterizes on. */
const INTAKE_FAILURE_COPY: FailureCopy = {
  messagesByCode: {
    photo_required: 'Прикрепите фото — оно обязательно при поступлении',
    photo_too_large: 'Фото больше 10 МБ — выберите файл поменьше или снимите новый',
    photo_unsupported_type: 'Формат не поддерживается: нужны файлы JPEG или PNG',
    duplicate_project_name:
      'Проект с таким названием уже существует — выберите его в списке проектов',
    project_not_found: 'Проект не найден — выберите проект из списка',
    media_type_not_found: 'Тип носителя не найден — выберите тип заново',
    invalid_project_name: 'Название проекта не может быть пустым',
    unsupported_media_type: 'Не удалось отправить форму — повторите попытку',
  },
  messagesByValidationPath: {
    '': PROJECT_SELECTION_MESSAGE,
    quantity: 'Количество должно быть не меньше 1',
    mediaTypeId: 'Выберите тип носителя',
    projectId: 'Выберите проект',
    projectName: 'Введите название проекта',
    naming: 'Проверьте заполнение поля «Именование»',
    intakeNote: 'Проверьте заполнение поля «Заметка поступления»',
  },
  genericFailureMessage: 'Не удалось сохранить поступление — повторите попытку',
};

/**
 * Maps an intake submission failure to the Russian message the sheet shows.
 *
 * @param failure The thrown value: an ApiError from the client (status,
 *   code, envelope details) or anything else — a network failure arrives
 *   as a TypeError because fetch rejected before any response.
 * @returns The human Russian message; never the server's English text.
 */
export function mapIntakeFailureToMessage(failure: unknown): string {
  return mapFailureToMessage(failure, INTAKE_FAILURE_COPY);
}

/**
 * One validation detail path → its Russian wording.
 *
 * Exported so the form can also mark a single field's status before the
 * request goes out: client-side zod issues carry the same field paths.
 *
 * @param path The dot-separated field path ('' for a form-level rule).
 * @returns The Russian wording for this path.
 */
export function messageForValidationDetail(path: string): string {
  return messageForValidationPath(path, INTAKE_FAILURE_COPY);
}