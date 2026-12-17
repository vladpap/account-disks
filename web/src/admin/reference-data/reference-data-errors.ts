import {
  mapFailureToMessage,
  messageForValidationPath,
  type FailureCopy,
} from '../../api/failure-copy.js';

/**
 * Human Russian text for rejected справочник actions (issue #54).
 *
 * The справочники screen's own copy records feed the shared
 * failure-copy skeleton (web/src/api/failure-copy.ts), which owns the
 * network, session, access, transient, and validation cascades every
 * form shares. The server answers failures with stable machine codes
 * and English messages (server/src/error-handler.ts); the English text
 * is for developers only. This pure mapping turns every failure the
 * screen can meet into the Russian copy the UI shows.
 *
 * Terminology follows GLOSSARY.md («проект», «носитель»); the screen
 * never deletes media types (решение #12), so no delete copy exists.
 */

/** The reference-data rule set the shared failure-copy skeleton parameterizes on. */
const REFERENCE_DATA_FAILURE_COPY: FailureCopy = {
  messagesByCode: {
    duplicate_project_name:
      'Проект с таким названием уже существует — измените название',
    duplicate_media_type_name:
      'Тип носителя с таким названием уже существует — измените название',
    invalid_project_name: 'Название проекта не может быть пустым',
    invalid_media_type_name: 'Название типа носителя не может быть пустым',
    // Rename answers a missing project/type with 404 (path convention,
    // server/src/errors.ts); the client shows the same Russian line.
    project_not_found: 'Проект не найден — обновите список и повторите попытку',
    media_type_not_found: 'Тип носителя не найден — обновите список и повторите попытку',
  },
  messagesByValidationPath: {
    name: 'Введите название',
  },
  genericFailureMessage: 'Не удалось сохранить — повторите попытку',
};

/**
 * Maps a справочник action failure to the Russian message the screen shows.
 *
 * @param failure The thrown value: an ApiError from the client (status,
 *   code, envelope details) or anything else — a network failure arrives
 *   as a TypeError because fetch rejected before any response.
 * @returns The human Russian message; never the server's English text.
 */
export function mapReferenceDataFailureToMessage(failure: unknown): string {
  return mapFailureToMessage(failure, REFERENCE_DATA_FAILURE_COPY);
}

/**
 * One validation detail path → its Russian wording.
 *
 * Exported so the editor sheet can mark the name field's status before
 * the request goes out: client-side zod issues carry the same field path.
 *
 * @param path The dot-separated field path ('' for a form-level rule).
 * @returns The Russian wording for this path.
 */
export function messageForReferenceDataValidation(path: string): string {
  return messageForValidationPath(path, REFERENCE_DATA_FAILURE_COPY);
}