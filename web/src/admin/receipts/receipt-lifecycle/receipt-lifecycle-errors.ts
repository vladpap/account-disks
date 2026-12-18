import { mapFailureToMessage, type FailureCopy } from '../../../api/failure-copy.js';

/**
 * Human Russian text for rejected card-lifecycle actions (issue #52,
 * spec #20, acceptance criterion «Ошибки — человеческим текстом»).
 *
 * The delete/restore action module's own copy record feeds the shared
 * failure-copy skeleton (web/src/api/failure-copy.ts), which owns the
 * network, session, access, transient, and validation cascades every
 * form shares. The action's own rule set is the soft-delete guard set
 * of the server (server/src/domain/receipts-admin.ts):
 * - already_deleted: DELETE of a card that is already deleted — a stale
 *   screen asked for a second delete;
 * - card_not_deleted: POST restore of a card that is not deleted — a
 *   stale screen still offered restore;
 * - receipt_not_found: the card is gone from the system.
 *
 * The endpoints take no request body, so there are no validation
 * paths — the record carries an empty one.
 *
 * The server answers failures with stable machine codes and English
 * messages (server/src/error-handler.ts); the English text is for
 * developers only. This pure mapping turns every failure the action can
 * meet into the Russian copy the UI shows — a network failure (fetch
 * itself threw, no ApiError) included.
 *
 * Terminology follows GLOSSARY.md: the deletion is soft («удалена» /
 * «восстановлена» per the journal's action labels — never «лог», never
 * «аудит», never a hard-delete promise such as «безвозвратно»).
 */

/** The card-lifecycle rule set the shared skeleton parameterizes on. */
const RECEIPT_LIFECYCLE_FAILURE_COPY: FailureCopy = {
  messagesByCode: {
    already_deleted: 'Эта карточка уже удалена — обновите экран и повторите попытку',
    card_not_deleted: 'Эта карточка не удалена — восстанавливать её не нужно, обновите экран',
    receipt_not_found: 'Карточка не найдена — возможно, ссылка устарела',
  },
  // The delete and restore endpoints take no request body: the server
  // never answers validation_failed for them.
  messagesByValidationPath: {},
  genericFailureMessage: 'Не удалось выполнить действие с карточкой — повторите попытку',
};

/**
 * Maps a card-lifecycle failure to the Russian message the action shows.
 *
 * @param failure The thrown value: an ApiError from the client (status,
 *   code, envelope details) or anything else — a network failure arrives
 *   as a TypeError because fetch rejected before any response.
 * @returns The human Russian message; never the server's English text.
 */
export function mapReceiptLifecycleFailureToMessage(failure: unknown): string {
  return mapFailureToMessage(failure, RECEIPT_LIFECYCLE_FAILURE_COPY);
}