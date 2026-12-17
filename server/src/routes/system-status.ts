import type { FastifyInstance } from 'fastify';
import { requireAdmin } from '../auth/middleware.js';
import {
  readBackupMark,
  type SystemStatusBackupMark,
} from '../domain/backup-mark.js';
import type { AppDatabase } from '../db/client.js';
import {
  listOutboxNotifications,
  type SystemStatusNotification,
} from '../domain/system-status.js';

/**
 * The system-status routes (tickets #57 and #68, spec #20): the
 * administrator reads the health slice of the system.
 *
 * GET /api/system-status/notifications answers with every outbox row —
 * delivery status (pending / sent / failed), attempt count, event, and
 * the card reference — for the system-status screen
 * (/admin/system-status). The answer is a plain array, failed rows
 * first so delivery problems are visible immediately (story 21). The
 * screen is read-only: there is no retry or resend endpoint, delivery
 * of undelivered notifications is the sender's merit (issue #18).
 *
 * GET /api/system-status/backup (ticket #68, story 20, decision #14)
 * answers with the last successful backup timestamp: the reader of
 * domain/backup-mark.ts reads the marker file the backup job writes
 * into the data directory (convention pinned there). A missing,
 * unreadable, or corrupt mark answers null — the screen's honest
 * «бэкапов не было» state — never an error (the ticket pins this).
 *
 * Both routes are administrator-only through the requireAdmin guard,
 * like every other admin endpoint; a participant gets 403 "forbidden".
 */

/**
 * Registers the system-status routes (tickets #57 and #68).
 *
 * @param app The Fastify instance to register the routes on.
 * @param database The Drizzle instance to query (notifications slice).
 * @param dataDirectory The data directory the backup marker file lives
 *   in (ticket #68); production resolves it as path.dirname(
 *   DATABASE_PATH), the test harness from its temporary directory.
 */
export function registerSystemStatusRoutes(
  app: FastifyInstance,
  database: AppDatabase,
  dataDirectory: string,
): void {
  app.get(
    '/api/system-status/notifications',
    { preHandler: requireAdmin },
    async (): Promise<SystemStatusNotification[]> => {
      return listOutboxNotifications(database);
    },
  );

  app.get(
    '/api/system-status/backup',
    { preHandler: requireAdmin },
    async (): Promise<SystemStatusBackupMark> => {
      return { lastBackupAt: readBackupMark(dataDirectory) };
    },
  );
}