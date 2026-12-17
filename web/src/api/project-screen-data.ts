/**
 * Data loading of the project screen (ticket #43, spec #19 variant B,
 * stories 11 and 14).
 *
 * The screen needs three endpoints' payloads at once:
 * - GET /api/receipts?projectId=… — the project's cards (no
 *   pagination exists; the «В наличии / Отдан заказчику» segment
 *   reshapes them client-side, the server has no segment filter, by
 *   design);
 * - GET /api/projects — the project's name for the header. There is
 *   no single-project endpoint, so the list is the source and the
 *   project is picked out of it by id;
 * - GET /api/media-types — the справочник the card rows join with
 *   for the media type name (the card payload carries only the id).
 *
 * All three requests ride the same session client (x-telegram-init-data
 * on every request) and run in parallel; a failure of any of them
 * rejects the whole load — the screen has no meaningful partial state,
 * so the caller shows one error state with a retry.
 */

import type { ApiClient } from './api-client.js';
import type {
  MediaTypeSummary,
  ProjectSummary,
  ReceiptListItem,
  ReceiptListResponse,
} from './types.js';

/** The combined payloads the project screen renders. */
export interface ProjectScreenData {
  /**
   * The project the screen is for, or null when the project list has
   * no such project (a stale deep link): the screen shows a
   * not-found state instead of an empty project.
   */
  readonly project: ProjectSummary | null;
  /** The project's cards, newest first; drives the segment filtering. */
  readonly receipts: ReceiptListItem[];
  /** The media-types справочник (id ASC); the card rows join with it. */
  readonly mediaTypes: MediaTypeSummary[];
}

/** The route-parameter shape of a project id: digits only. */
const PROJECT_ID_PATTERN = /^\d+$/;

/**
 * Parses the :projectId route parameter into an API project id.
 *
 * The route only ever receives ids produced by the app (the main
 * screen navigates to /project/<id>), so anything else is a hand-made
 * or stale deep link; the caller redirects those instead of fetching.
 *
 * @param projectIdParam The raw :projectId route parameter, if any.
 * @returns The positive integer project id, or null when the parameter
 *   is missing or not a positive integer.
 */
export function parseProjectIdParam(projectIdParam: string | undefined): number | null {
  if (projectIdParam === undefined || !PROJECT_ID_PATTERN.test(projectIdParam)) {
    return null;
  }
  const projectId = Number(projectIdParam);
  return projectId >= 1 ? projectId : null;
}

/**
 * Loads everything the project screen shows in one round trip pair.
 *
 * @param apiClient The session client (initData header attached).
 * @param projectId The positive integer project id from the route.
 * @returns The project (null when the list has no such project), its
 *   cards, and the media-types справочник.
 * @throws ApiError When any endpoint fails (the first failure wins).
 */
export async function fetchProjectScreenData(
  apiClient: ApiClient,
  projectId: number,
): Promise<ProjectScreenData> {
  const [projects, receiptList, mediaTypes] = await Promise.all([
    apiClient.request<ProjectSummary[]>('/api/projects'),
    apiClient.request<ReceiptListResponse>(`/api/receipts?projectId=${projectId}`),
    apiClient.request<MediaTypeSummary[]>('/api/media-types'),
  ]);
  return {
    project: projects.find((project) => project.id === projectId) ?? null,
    receipts: receiptList.receipts,
    mediaTypes,
  };
}