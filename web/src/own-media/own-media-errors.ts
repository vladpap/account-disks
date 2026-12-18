import {
  mapFailureToMessage,
  messageForValidationPath,
  type FailureCopy,
} from '../api/failure-copy.js';

/**
 * Human Russian text for rejected own-media actions (issue #46, story 25).
 *
 * The own-media sheet's own copy records feed the shared failure-copy
 * skeleton (web/src/api/failure-copy.ts), which owns the network,
 * session, access, transient, and validation cascades every form sheet
 * shares. The form's own rule set differs from the intake one: the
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

/** The own-media rule set the shared failure-copy skeleton parameterizes on. */
const OWN_MEDIA_FAILURE_COPY: FailureCopy = {
  messagesByCode: {
    photo_too_large: 'Фото больше 10 МБ — выберите файл поменьше или снимите новый',
    photo_unsupported_type: 'Формат не поддерживается: нужны файлы JPEG или PNG',
    project_not_found: 'Проект не найден — выберите проект из списка',
    media_type_not_found: 'Тип носителя не найден — выберите тип заново',
    unsupported_media_type: 'Не удалось отправить форму — повторите попытку',
  },
  messagesByValidationPath: {
    projectId: 'Выберите проект',
    mediaTypeId: 'Выберите тип носителя',
    quantity: 'Количество должно быть не меньше 1',
    handoverNote: 'Проверьте заполнение поля «Заметка отдачи»',
  },
  genericFailureMessage: 'Не удалось сохранить свои носители — повторите попытку',
};

/**
 * Maps an own-media submission failure to the Russian message the sheet shows.
 *
 * @param failure The thrown value: an ApiError from the client (status,
 *   code, envelope details) or anything else — a network failure arrives
 *   as a TypeError because fetch rejected before any response.
 * @returns The human Russian message; never the server's English text.
 */
export function mapOwnMediaFailureToMessage(failure: unknown): string {
  return mapFailureToMessage(failure, OWN_MEDIA_FAILURE_COPY);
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
  return messageForValidationPath(path, OWN_MEDIA_FAILURE_COPY);
}