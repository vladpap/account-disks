import type { FastifyInstance } from 'fastify';
import { requireAdmin } from '../auth/middleware.js';
import type { AppDatabase } from '../db/client.js';
import {
  listOutboxNotifications,
  type SystemStatusNotification,
} from '../domain/system-status.js';

/**
 * The system-status routes (ticket #57, spec #20): the administrator
 * reads the health slice of the system.
 *
 * GET /api/system-status/notifications answers with every outbox row —
 * delivery status (pending / sent / failed), attempt count, event, and
 * the card reference — for the system-status screen
 * (/admin/system-status). The answer is a plain array, failed rows
 * first so delivery problems are visible immediately (story 21). The
 * screen is read-only: there is no retry or resend endpoint, delivery
 * of undelivered notifications is the sender's merit (issue #18).
 *
 * The path keeps the surface extensible on purpose: ticket #68 will add
 * the backup-mark read (the date of the last successful backup) to the
 * same /api/system-status family. This registrar is the seam that
 * grows — the notification route stays exactly as it is.
 *
 * Administrator-only through the requireAdmin guard, like every other
 * admin endpoint; a participant gets 403 "forbidden".
 */

/**
 * Registers the system-status routes (ticket #57).
 *
 * @param app The Fastify instance to register the routes on.
 * @param database The Drizzle instance to query.
 */
export function registerSystemStatusRoutes(app: FastifyInstance, database: AppDatabase): void {
  app.get(
    '/api/system-status/notifications',
    { preHandler: requireAdmin },
    async (): Promise<SystemStatusNotification[]> => {
      return listOutboxNotifications(database);
    },
  );
}