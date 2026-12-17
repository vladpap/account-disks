import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireAuthenticatedMember, requireMember } from '../auth/middleware.js';
import type { AppDatabase } from '../db/client.js';
import { HttpError } from '../errors.js';
import {
  getChangeJournal,
  getReceiptChangeHistory,
  type ChangeLogEntry,
} from '../domain/change-log.js';

/**
 * The change-log routes (issue #27, glossary: «журнал изменений»):
 * GET /api/receipts/:id/log answers with the immutable history of one
 * card — time (UTC), author, action, and «было → стало» per field for
 * edits; GET /api/change-log answers with the global journal across every
 * card, administrators only.
 *
 * Both answers are plain arrays, newest first (timestamp, row id as
 * tie-break), like the other list endpoints. The history follows the
 * card-read rule (decision #3): a deleted card's history is visible to
 * administrators only, and everyone else gets the same 404 as the card
 * read. The journal is administrator-only through the requireAdmin guard.
 *
 * The change log itself is INSERT-only at the application level; see
 * domain/change-log.ts, which reads it and must stay read-only.
 */

/** Path-params schema for the card-history route; same shape as the card read. */
const receiptIdParamsSchema = z.object({
  id: z.coerce.number().int().min(1),
});

/**
 * Registers the change-log routes (issue #27).
 *
 * GET /api/receipts/:id/log reads one card's change history for any
 * authenticated member, following the card-read visibility rule (decision
 * #3): missing and hidden (deleted, non-admin) cards both answer 404
 * "receipt_not_found", so existence is not leaked.
 *
 * GET /api/change-log reads the global journal across every card; it is
 * administrator-only (requireAdmin answers participants with 403
 * "forbidden"). Entries include the receipt id so clients can link them
 * back to cards. The full list is returned; pagination is not provided at
 * this scale.
 *
 * @param app The Fastify instance to register the routes on.
 * @param database The Drizzle instance to query.
 */
export function registerChangeLogRoutes(app: FastifyInstance, database: AppDatabase): void {
  app.get('/api/receipts/:id/log', { preHandler: requireMember }, async (request): Promise<ChangeLogEntry[]> => {
    const { id } = receiptIdParamsSchema.parse(request.params);
    const entries = getReceiptChangeHistory(database, id, requireAuthenticatedMember(request));
    if (entries === null) {
      // Missing or hidden from this viewer (deleted, non-admin) — the same
      // answer either way, so existence is not leaked (decision #3).
      throw new HttpError(404, 'receipt_not_found', `Receipt ${id} does not exist`);
    }
    return entries;
  });

  app.get('/api/change-log', { preHandler: requireAdmin }, async (): Promise<ChangeLogEntry[]> => {
    return getChangeJournal(database);
  });
}