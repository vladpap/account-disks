import type { ApiClient } from '../../api/api-client.js';
import type {
  SystemStatusBackupMark,
  SystemStatusNotification,
} from '../../api/types.js';
import { mapSystemStatusFailureToMessage } from './system-status-errors.js';

/**
 * The data load of the system-status screen (tickets #57 and #68):
 * two reads joined in one load — the notifications of
 * GET /api/system-status/notifications and the backup mark of
 * GET /api/system-status/backup — through Promise.all, so the screen
 * has a single loading/ready lifecycle for both (a half-loaded status
 * screen would mislead; either read failing fails the load).
 *
 * The loader never rejects: every failure becomes the `failed` payload
 * variant with the screen's human Russian copy (system-status-errors).
 * That is deliberate — the screen's lifecycle hook (useScreenData) has
 * no per-failure message channel, so a rejecting loader could only show
 * the generic banner; mapping inside the payload keeps the role,
 * session, outage, and network copy reachable while the hook still owns
 * the loading/ready lifecycle and the refresh bus.
 *
 * The backup mark is honest by design on the server: a missing,
 * unreadable, or corrupt marker arrives as null (the screen's
 * «бэкапов не было» state), never as a load failure — the ticket pins
 * this, and the payload carries null through untouched.
 */

/** The endpoint path of the notifications read (server route, ticket #57). */
export const SYSTEM_STATUS_NOTIFICATIONS_PATH = '/api/system-status/notifications';

/** The endpoint path of the backup-mark read (server route, ticket #68). */
export const SYSTEM_STATUS_BACKUP_PATH = '/api/system-status/backup';

/**
 * What the screen renders from one load: the notifications and the
 * backup mark (ready) or the human failure copy (failed).
 */
export type SystemStatusScreenData =
  | {
      readonly kind: 'ready';
      readonly notifications: SystemStatusNotification[];
      readonly backupMark: SystemStatusBackupMark;
    }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * Loads the system-status screen data: every outbox notification and
 * the backup mark.
 *
 * @param apiClient The session client (initData header attached).
 * @returns The ready payload with every outbox row (failed first — the
 *   server's order) and the backup mark (its lastBackupAt null in the
 *   honest no-backups state), or the failed payload with the mapped
 *   copy. Never throws: failures are payload, not exceptions.
 */
export async function loadSystemStatusScreenData(
  apiClient: ApiClient,
): Promise<SystemStatusScreenData> {
  try {
    const [notifications, backupMark] = await Promise.all([
      apiClient.request<SystemStatusNotification[]>(SYSTEM_STATUS_NOTIFICATIONS_PATH),
      apiClient.request<SystemStatusBackupMark>(SYSTEM_STATUS_BACKUP_PATH),
    ]);
    return { kind: 'ready', notifications, backupMark };
  } catch (failure) {
    return { kind: 'failed', message: mapSystemStatusFailureToMessage(failure) };
  }
}