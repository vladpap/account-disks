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
 * Route guard that rejects requests without an authenticated member.
 *
 * Compose it as a route-level preHandler: `preHandler: requireMember`.
 * Answers 401 with code "unauthenticated" through the unified error handler.
 */
export const requireMember: preHandlerHookHandler = async (request) => {
  if (request.member === null) {
    throw new HttpError(401, 'unauthenticated', 'Telegram member is not authenticated');
  }
};