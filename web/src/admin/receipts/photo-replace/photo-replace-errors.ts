import { mapFailureToMessage, type FailureCopy } from '../../../api/failure-copy.js';

/**
 * Human Russian text for rejected photo replacements (ticket #56,
 * spec #20).
 *
 * The replacement sheet's own copy records feed the shared failure-copy
 * skeleton (web/src/api/failure-copy.ts), which owns the network,
 * session, access, transient, and validation cascades every form sheet
 * shares. The server answers failures with stable machine codes and
 * English messages (server/src/routes/receipts-photo.ts); the codes are
 * pinned by server/test/receipts-photo-replace.test.ts:
 * photo_too_large (413), photo_unsupported_type (400), photo_required
 * (400), forbidden (403), unauthenticated (401), receipt_not_found
 * (404), and validation_failed (400) for extra or duplicate photo parts.
 *
 * Two rules bind every message here: terminology follows GLOSSARY.md
 * («фото», «карточка»; never «лог»/«аудит»), and no message may promise
 * chat delivery — the outbox is async and its delivery is not tracked
 * (решение #18); only the replacement is confirmed.
 */

/** The photo-replacement rule set the shared skeleton parameterizes on. */
const PHOTO_REPLACE_FAILURE_COPY: FailureCopy = {
  messagesByCode: {
    photo_required: 'Выберите фото — оно обязательно для замены',
    photo_too_large: 'Фото больше 10 МБ — выберите файл поменьше или снимите новый',
    photo_unsupported_type: 'Формат не поддерживается: нужны файлы JPEG или PNG',
    receipt_not_found: 'Карточка не найдена — возможно, ссылка устарела',
  },
  messagesByValidationPath: {
    // The replacement route raises validation_failed for extra or
    // duplicate photo parts; a future detail-less form-level rule would
    // carry the empty path, so it gets the photo wording too.
    '': 'Проверьте выбранный файл фото и повторите попытку',
  },
  genericFailureMessage: 'Не удалось заменить фото — повторите попытку',
};

/**
 * Maps a photo-replacement submission failure to the Russian message the
 * sheet shows.
 *
 * @param failure The thrown value: an ApiError from the client (status,
 *   code, envelope details) or anything else — a network failure arrives
 *   as a TypeError because fetch rejected before any response.
 * @returns The human Russian message; never the server's English text.
 */
export function mapPhotoReplaceFailureToMessage(failure: unknown): string {
  return mapFailureToMessage(failure, PHOTO_REPLACE_FAILURE_COPY);
}