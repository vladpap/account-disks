import type { ApiClient } from '../../api/api-client.js';
import type { SystemStatusNotification } from '../../api/types.js';
import { mapSystemStatusFailureToMessage } from './system-status-errors.js';

/**
 * The data load of the system-status screen (ticket #57): the
 * notifications read of GET /api/system-status/notifications, the one
 * endpoint the screen shows today. Ticket #68 will extend this screen
 * with the backup-mark block; its read will join this loader (or sit
 * beside it) without changing the shapes below.
 *
 * The loader never rejects: every failure becomes the `failed` payload
 * variant with the screen's human Russian copy (system-status-errors).
 * That is deliberate — the screen's lifecycle hook (useScreenData) has
 * no per-failure message channel, so a rejecting loader could only show
 * the generic banner; mapping inside the payload keeps the role,
 * session, outage, and network copy reachable while the hook still owns
 * the loading/ready lifecycle and the refresh bus.
 */

/** The endpoint path of the notifications read (server route, ticket #57). */
export const SYSTEM_STATUS_NOTIFICATIONS_PATH = '/api/system-status/notifications';

/**
 * What the screen renders from one load: the notifications (ready) or
 * the human failure copy (failed).
 */
export type SystemStatusScreenData =
  | { readonly kind: 'ready'; readonly notifications: SystemStatusNotification[] }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * Loads the notifications the system-status screen shows.
 *
 * @param apiClient The session client (initData header attached).
 * @returns The ready payload with every outbox row (failed first — the
 *   server's order), or the failed payload with the mapped copy. Never
 *   throws: failures are payload, not exceptions.
 */
export async function loadSystemStatusScreenData(
  apiClient: ApiClient,
): Promise<SystemStatusScreenData> {
  try {
    const notifications = await apiClient.request<SystemStatusNotification[]>(
      SYSTEM_STATUS_NOTIFICATIONS_PATH,
    );
    return { kind: 'ready', notifications };
  } catch (failure) {
    return { kind: 'failed', message: mapSystemStatusFailureToMessage(failure) };
  }
}