/**
 * Data loading of the admin card screen (issue #50, spec #20).
 *
 * The screen renders one card and needs four endpoints' payloads:
 * - GET /api/receipts/:id — the detail answer: the card fields plus
 *   the soft-delete stamp and the intake/handover author names (the
 *   issue #50 extension, domain/receipts.ts ReceiptCardDetail);
 * - GET /api/receipts/:id/log — the card's change history (the entries
 *   carry authorName since issue #53; the same shape as the global
 *   journal, rendered through the reusable ChangeLogEntryRow);
 * - GET /api/media-types and GET /api/projects — the справочники the
 *   fields join with (тип носителя, проект) and the «было → стало»
 *   lines resolve ids through.
 *
 * The one distinction the screen needs from the other loaders: a 404
 * from the card read is a legitimate «карточка не найдена» state (a
 * stale or hand-made deep link), not a load failure — the loader maps
 * it to the not_found state and fetches nothing else. Every other
 * failure (network, 5xx, a справочник failure) propagates so the
 * screen shows the error banner with a retry. The card read runs
 * first, alone: when the card is not found the remaining requests
 * would only 404 after it, so they never go out.
 *
 * All requests ride the same session client (x-telegram-init-data on
 * every request); the three remaining ones run in parallel.
 */

import { ApiError } from '../../api/api-client.js';
import type { ApiClient } from '../../api/api-client.js';
import type { ChangeLogReferenceNames } from '../journal-format.js';
import type {
  ChangeLogEntry,
  MediaTypeSummary,
  ProjectSummary,
  ReceiptCardDetail,
} from '../../api/types.js';

/** The route-parameter shape of a card id: one or more digits. */
const RECEIPT_ID_PATTERN = /^\d+$/;

/**
 * Parses the :receiptId route parameter into a card id.
 *
 * A parameter that is not a positive integer is a stale or hand-made
 * deep link: the screen redirects to the registry instead of fetching
 * (the same rule as the project screen's parseProjectIdParam).
 *
 * @param receiptIdParam The raw :receiptId route parameter.
 * @returns The card id, or null when the parameter cannot identify one.
 */
export function parseReceiptIdParam(receiptIdParam: string | undefined): number | null {
  if (receiptIdParam === undefined || !RECEIPT_ID_PATTERN.test(receiptIdParam)) {
    return null;
  }
  const receiptId = Number(receiptIdParam);
  return receiptId >= 1 ? receiptId : null;
}

/**
 * What the card screen renders: either the card with its history and
 * the справочник joins, or the not-found state of a stale deep link.
 */
export type ReceiptCardScreenData =
  | {
      readonly kind: 'found';
      /** The card detail answer (deleted cards included for admins). */
      readonly card: ReceiptCardDetail;
      /** The card's change history, newest first. */
      readonly history: ChangeLogEntry[];
      /** The справочник id→name maps the fields and edits join with. */
      readonly referenceNames: ChangeLogReferenceNames;
    }
  | {
      /** The card does not exist (404) — the screen's «карточка не найдена» state. */
      readonly kind: 'not_found';
    };

/**
 * Loads everything the card screen shows for one card.
 *
 * @param apiClient The session client (initData header attached).
 * @param receiptId The positive integer card id from the route.
 * @returns The found state with the card, its history, and the
 *   справочник name maps; or the not_found state when the card read
 *   answers 404.
 * @throws ApiError When the card read fails with anything other than
 *   404, or the history / справочник requests fail (the first failure
 *   wins) — the screen shows its error banner with a retry.
 */
export async function fetchReceiptCardScreenData(
  apiClient: ApiClient,
  receiptId: number,
): Promise<ReceiptCardScreenData> {
  // The card read runs first, alone: a 404 here ends the load as the
  // not-found state, and the requests that follow would only 404 after
  // it, so they never go out.
  let card: ReceiptCardDetail;
  try {
    card = await apiClient.request<ReceiptCardDetail>(`/api/receipts/${receiptId}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { kind: 'not_found' };
    }
    throw error;
  }

  const [history, mediaTypes, projects] = await Promise.all([
    apiClient.request<ChangeLogEntry[]>(`/api/receipts/${receiptId}/log`),
    apiClient.request<MediaTypeSummary[]>('/api/media-types'),
    apiClient.request<ProjectSummary[]>('/api/projects'),
  ]);
  return {
    kind: 'found',
    card,
    history,
    referenceNames: {
      mediaTypeNameById: new Map(mediaTypes.map((mediaType) => [mediaType.id, mediaType.name])),
      projectNameById: new Map(projects.map((project) => [project.id, project.name])),
    },
  };
}