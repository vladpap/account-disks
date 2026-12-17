/**
 * Data loading of the admin card registry screen (issue #49, spec #20).
 *
 * The screen renders one dense row per card and needs three endpoints'
 * payloads at once:
 * - GET /api/receipts — the whole card list; administrators receive
 *   deleted cards too (marked with deletedAt), which is the point of
 *   this registry. The server-side filters (projectId, date ranges)
 *   exist but the screen narrows the fetched list client-side instead
 *   (receipt-registry-filters.ts), the established pattern for lists
 *   without pagination and without a server search;
 * - GET /api/projects — the project names the search matches and the
 *   rows and project filter display;
 * - GET /api/media-types — the media type names the rows show.
 *
 * All three requests ride the same session client (x-telegram-init-data
 * on every request) and run in parallel; a failure of any of them
 * rejects the whole load — the screen has no meaningful partial state,
 * so the caller shows one error state with a retry.
 */

import type { ApiClient } from '../../api/api-client.js';
import type {
  MediaTypeSummary,
  ProjectSummary,
  ReceiptListItem,
  ReceiptListResponse,
} from '../../api/types.js';

/** The combined payloads the admin registry screen renders. */
export interface AdminReceiptRegistryData {
  /** All cards, newest first, deleted ones included (deletedAt set). */
  readonly receipts: ReceiptListItem[];
  /** The project list, ordered by name ASC (the server's order). */
  readonly projects: ProjectSummary[];
  /** The media-types справочник, in id order. */
  readonly mediaTypes: MediaTypeSummary[];
}

/**
 * Loads everything the admin registry screen shows in one round trip
 * triple.
 *
 * @param apiClient The session client (initData header attached).
 * @returns The card list, the project list, and the media types.
 * @throws ApiError When any endpoint fails (the first failure wins).
 */
export async function fetchAdminReceiptRegistryData(
  apiClient: ApiClient,
): Promise<AdminReceiptRegistryData> {
  const [receiptList, projects, mediaTypes] = await Promise.all([
    apiClient.request<ReceiptListResponse>('/api/receipts'),
    apiClient.request<ProjectSummary[]>('/api/projects'),
    apiClient.request<MediaTypeSummary[]>('/api/media-types'),
  ]);
  return {
    receipts: receiptList.receipts,
    projects,
    mediaTypes,
  };
}