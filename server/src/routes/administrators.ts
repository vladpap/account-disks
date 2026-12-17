/**
 * The administrator management routes (issue #31, spec #17 user story 20):
 * GET /api/admins lists the administrators, POST /api/admins grants the
 * role, DELETE /api/admins/:telegramUserId revokes it. Every route is
 * administrator-only via the requireAdmin guard (403 "forbidden" for
 * participants). The last-administrator invariant lives in the domain
 * operation, not here.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin } from '../auth/middleware.js';
import type { AppDatabase } from '../db/client.js';
import {
  grantAdministrator,
  listAdministrators,
  revokeAdministrator,
  type AdministratorSummary,
} from '../domain/administrators.js';

/**
 * Validation schema for the grant body. The Telegram user id identifies the
 * user to promote (the users row may not exist yet — the domain upserts
 * it); the display name is required because the users row needs a non-null
 * first name. Unknown fields are ignored, like on every other body.
 */
const grantAdministratorBodySchema = z.object({
  telegramUserId: z.coerce.number().int().positive(),
  firstName: z.string().trim().min(1),
});

/** Path-params schema for the revoke route. */
const administratorIdParamsSchema = z.object({
  telegramUserId: z.coerce.number().int().positive(),
});

/**
 * Registers the administrator management routes (issue #31).
 *
 * GET answers the administrator list ordered by Telegram user id. POST
 * grants the role and answers 200 with the resulting summary — granting is
 * idempotent, so an already-administrator grant is a success no-op rather
 * than a creation. DELETE answers 204 on success and rejects unknown users
 * (404 "user_not_found"), non-administrators (409 "not_an_administrator"),
 * and the last remaining administrator (409 "last_administrator").
 *
 * @param app The Fastify instance to register the routes on.
 * @param database The Drizzle instance the domain operations query.
 */
export function registerAdministratorRoutes(app: FastifyInstance, database: AppDatabase): void {
  app.get('/api/admins', { preHandler: requireAdmin }, async (): Promise<AdministratorSummary[]> => {
    return listAdministrators(database);
  });

  app.post('/api/admins', { preHandler: requireAdmin }, async (request): Promise<AdministratorSummary> => {
    const body = grantAdministratorBodySchema.parse(request.body ?? {});
    return grantAdministrator(database, { ...body, createdAtUtc: new Date().toISOString() });
  });

  app.delete('/api/admins/:telegramUserId', { preHandler: requireAdmin }, async (request, reply) => {
    const params = administratorIdParamsSchema.parse(request.params);
    revokeAdministrator(database, params.telegramUserId);
    return reply.code(204).send();
  });
}