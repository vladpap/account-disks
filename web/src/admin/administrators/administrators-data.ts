import type { ApiClient } from '../../api/api-client.js';
import type { AdministratorSummary } from '../../api/types.js';

/**
 * The data loader of the administrators screen (ticket #55, spec #20).
 *
 * GET /api/admins is the finished server endpoint of issue #31: the
 * administrator list ordered by Telegram user id. The screen loads it
 * through useScreenData (loading/ready/failed + the refresh-bus
 * subscription), so a failed answer rejects here and the screen shows
 * its error state; a successful save on the screen emits the bus and
 * this loader runs again.
 *
 * @param apiClient The session API client (initData header attached).
 * @returns The administrator list from the server.
 * @throws ApiError When the endpoint answers a failure.
 */
export function fetchAdministrators(apiClient: ApiClient): Promise<AdministratorSummary[]> {
  return apiClient.request<AdministratorSummary[]>('/api/admins');
}