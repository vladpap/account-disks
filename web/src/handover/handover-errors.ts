import {
  mapFailureToMessage,
  messageForValidationPath,
  type FailureCopy,
} from '../api/failure-copy.js';

/**
 * Human Russian text for rejected handover actions (issue #44, story 25).
 *
 * The handover sheet's own copy records feed the shared failure-copy
 * skeleton (web/src/api/failure-copy.ts), which owns the network,
 * session, access, transient, and validation cascades every form sheet
 * shares. The handover's own rule set is the smallest: the body has one
 * optional field (заметка отдачи), so the photo and form-field codes
 * never appear, and the two handover-specific 409s take the stage:
 * - handover_already_marked: the card already carries a handover date —
 *   the mark is stamped once (решение #7);
 * - handover_not_allowed: an own-media card or a card without an intake
 *   date cannot be handed over — the sheet does not offer the button for
 *   those cards, but a 409 can still arrive from a stale list.
 *
 * The server answers failures with stable machine codes and English
 * messages (server/src/error-handler.ts); the English text is for
 * developers only. This pure mapping turns every failure the handover
 * sheet can meet into the Russian copy the UI shows — a network failure
 * (fetch itself threw, no ApiError) included.
 *
 * Two rules bind every message here: terminology follows GLOSSARY.md
 * («отдача», «заметка отдачи», «в наличии», «отдан заказчику» — never
 * their forbidden synonyms), and no message may promise chat delivery —
 * the outbox is async and its delivery is not tracked (решение #18);
 * only the card save is confirmed.
 */

/** The handover rule set the shared failure-copy skeleton parameterizes on. */
const HANDOVER_FAILURE_COPY: FailureCopy = {
  messagesByCode: {
    handover_already_marked: 'Карточка уже отдана заказчику — повторная отметка отдачи невозможна',
    handover_not_allowed:
      'Отдача недоступна для этой карточки — отметка отдачи проставляется только для поступлений в наличии',
    receipt_not_found: 'Карточка не найдена — обновите список и повторите попытку',
  },
  messagesByValidationPath: {
    handoverNote: 'Проверьте заполнение поля «Заметка отдачи»',
  },
  genericFailureMessage: 'Не удалось оформить отдачу — повторите попытку',
};

/**
 * Maps a handover submission failure to the Russian message the sheet shows.
 *
 * @param failure The thrown value: an ApiError from the client (status,
 *   code, envelope details) or anything else — a network failure arrives
 *   as a TypeError because fetch rejected before any response.
 * @returns The human Russian message; never the server's English text.
 */
export function mapHandoverFailureToMessage(failure: unknown): string {
  return mapFailureToMessage(failure, HANDOVER_FAILURE_COPY);
}

/**
 * One validation detail path → its Russian wording.
 *
 * Exported so the sheet can also mark the note field's status before the
 * request goes out: client-side zod issues carry the same field paths.
 *
 * @param path The dot-separated field path.
 * @returns The Russian wording for this path; the generic check-forms
 *   line for anything unknown (including the empty form-level path,
 *   which the handover body has no rules for).
 */
export function messageForHandoverValidationDetail(path: string): string {
  return messageForValidationPath(path, HANDOVER_FAILURE_COPY);
}