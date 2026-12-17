/**
 * The current-member route (issue #34).
 *
 * GET /api/me answers with the authenticated participant: the Telegram id
 * and the isAdmin flag — exactly the two fields the client needs. The CRM
 * frontend uses the role to hide admin pages from non-administrators
 * (issue #20); the flag comes from the users directory, seeded from
 * ADMIN_TELEGRAM_ID on the first start and managed by the web interface
 * afterwards (decision #3).
 *
 * The route is protected like every /api route: a request without a valid
 * initData header answers the standard 401, and a request with an invalid
 * or stale one is rejected by the member resolver with its structured code
 * (issue #34).
 */
import type { FastifyInstance } from 'fastify';
import { requireAuthenticatedMember, requireMember } from '../auth/middleware.js';

/** The current member as the client sees it (issue #34). */
export interface CurrentMemberResponse {
  /** Telegram user id; matches users.telegram_user_id. */
  telegramUserId: number;
  /** Whether the member is an administrator (glossary: "Администратор"). */
  isAdmin: boolean;
}

/**
 * Registers the current-member route.
 *
 * @param app The Fastify instance to register the route on.
 */
export function registerCurrentMemberRoute(app: FastifyInstance): void {
  app.get('/api/me', { preHandler: requireMember }, (request): CurrentMemberResponse => {
    const member = requireAuthenticatedMember(request);
    return { telegramUserId: member.telegramUserId, isAdmin: member.isAdmin };
  });
}