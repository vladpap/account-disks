import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { HttpError } from '../errors.js';
import type { Member } from './member.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The authenticated member, or null when no identity could be resolved. */
    member: Member | null;
  }
}

/**
 * Resolves the member behind a request.
 *
 * The production implementation comes from the Telegram-integration slice
 * (verify initData, look the user up); tests substitute a fixed member.
 * Returning null means "no authenticated identity for this request".
 */
export type MemberResolver = (request: FastifyRequest) => Member | null | Promise<Member | null>;

/**
 * Registers member authentication on the application.
 *
 * Every request that reaches a route handler gets request.member set from
 * the resolver before the handler's own preHandlers run. Routes that need
 * an identity compose the requireMember guard; public routes (health) do not.
 *
 * @param app The Fastify instance to register the hook on.
 * @param memberResolver Source of the authenticated member.
 */
export function registerMemberAuthentication(app: FastifyInstance, memberResolver: MemberResolver): void {
  app.decorateRequest('member', null);
  app.addHook('onRequest', async (request) => {
    request.member = (await memberResolver(request)) ?? null;
  });
}

/**
 * Returns the authenticated member behind a request.
 *
 * Compose it in handlers that already run behind the requireMember guard to
 * get a `Member` type instead of `Member | null`, without a cast; the throw
 * is unreachable there and exists for standalone use.
 *
 * @param request The request to read the member from.
 * @returns The authenticated member.
 * @throws HttpError 401 "unauthenticated" when no member is resolved.
 */
export function requireAuthenticatedMember(request: FastifyRequest): Member {
  if (request.member === null) {
    throw new HttpError(401, 'unauthenticated', 'Telegram member is not authenticated');
  }
  return request.member;
}

/**
 * Route guard that rejects requests without an authenticated member.
 *
 * Compose it as a route-level preHandler: `preHandler: requireMember`.
 * Answers 401 with code "unauthenticated" through the unified error handler.
 */
export const requireMember: preHandlerHookHandler = async (request) => {
  requireAuthenticatedMember(request);
};

/**
 * Route guard that rejects requests from members without the administrator
 * role (glossary: «Администратор»).
 *
 * Compose it as a route-level preHandler behind authentication:
 * `preHandler: requireAdmin`. Answers 403 with code "forbidden" through the
 * unified error handler. Domain operations may still re-check the role
 * themselves; this guard covers route-level rejection of participants.
 */
export const requireAdmin: preHandlerHookHandler = async (request) => {
  const member = requireAuthenticatedMember(request);
  if (!member.isAdmin) {
    // The message text is pinned by test/errors.test.ts («Administrator
    // role required»); keep the guard and the probe test in sync.
    throw new HttpError(403, 'forbidden', 'Administrator role required');
  }
};