import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireAuthenticatedMember } from '../auth/middleware.js';
import type { AppDatabase } from '../db/client.js';
import { deleteReceipt, restoreReceipt } from '../domain/receipts-admin.js';

/**
 * Administrator card-lifecycle routes (issue #29, spec #17 stories 15–16):
 * DELETE /api/receipts/:id softly deletes a card — the data stays, the
 * delete stamp and a «deleted» journal entry are written in one
 * transaction — and POST /api/receipts/:id/restore brings the card back to
 * the registry with a «restored» journal entry.
 *
 * Both routes are administrator-only through the requireAdmin guard
 * (participants get 403 "forbidden", unauthenticated requests 401
 * "unauthenticated"). The answers carry the updated card with its
 * delete stamp, so the admin interface sees the deletion moment (and its
 * absence after a restore).
 */

/** Path-params schema for the card-admin routes; same shape as the card read. */
const receiptIdParamsSchema = z.object({
  id: z.coerce.number().int().min(1),
});

/**
 * Registers the administrator card-lifecycle routes (issue #29).
 *
 * DELETE /api/receipts/:id soft-deletes the card: unknown ids answer
 * 404 "receipt_not_found", an already deleted card 409 "already_deleted".
 *
 * POST /api/receipts/:id/restore restores the card: unknown ids answer
 * 404 "receipt_not_found", a card that is not deleted 409
 * "card_not_deleted".
 *
 * @param app The Fastify instance to register the routes on.
 * @param database The Drizzle instance to query.
 */
export function registerReceiptAdminRoutes(app: FastifyInstance, database: AppDatabase): void {
  app.delete('/api/receipts/:id', { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = receiptIdParamsSchema.parse(request.params);
    const card = deleteReceipt(database, {
      receiptId: id,
      author: requireAuthenticatedMember(request),
    });
    return reply.status(200).send(card);
  });

  app.post('/api/receipts/:id/restore', { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = receiptIdParamsSchema.parse(request.params);
    const card = restoreReceipt(database, {
      receiptId: id,
      author: requireAuthenticatedMember(request),
    });
    return reply.status(200).send(card);
  });
}