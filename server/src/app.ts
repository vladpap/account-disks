import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { registerMemberAuthentication, type MemberResolver } from './auth/middleware.js';
import type { AppDatabase } from './db/client.js';
import { registerErrorHandling } from './error-handler.js';
import { registerHealthRoute } from './routes/health.js';
import { registerMediaTypeRoutes } from './routes/media-types.js';
import { registerProjectRoutes } from './routes/projects.js';

/** Everything the application needs from its environment. */
export interface AppDependencies {
  /** Drizzle database instance; domain operations query through it. */
  database: AppDatabase;
  /** Source of the authenticated member; see the Telegram-integration slice. */
  memberResolver: MemberResolver;
}

/**
 * Builds the Fastify application.
 *
 * This is the single composition point of the server: plugins, middleware,
 * and routes are registered here, and both the production entry point and
 * the integration test harness create their application through it.
 *
 * @param dependencies Environment services injected into the application.
 * @returns A configured Fastify instance, not yet listening.
 */
export function buildApp(dependencies: AppDependencies): FastifyInstance {
  const app = Fastify({ logger: false });
  registerErrorHandling(app);
  registerMemberAuthentication(app, dependencies.memberResolver);
  registerHealthRoute(app);
  registerMediaTypeRoutes(app, dependencies.database);
  registerProjectRoutes(app, dependencies.database);
  return app;
}