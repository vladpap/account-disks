import Fastify from 'fastify';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { registerMemberAuthentication, type MemberResolver } from './auth/middleware.js';
import type { AppDatabase } from './db/client.js';
import { MAX_PHOTO_BYTES } from './domain/photos.js';
import { registerErrorHandling } from './error-handler.js';
import { registerHealthRoute } from './routes/health.js';
import { registerCurrentMemberRoute } from './routes/me.js';
import { registerMediaTypeRoutes } from './routes/media-types.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerReceiptRoutes } from './routes/receipts.js';
import type { Clock } from './telegram/clock.js';
import type { TelegramClient } from './telegram/client.js';

declare module 'fastify' {
  interface FastifyInstance {
    /**
     * The injected Telegram client (issue #33). Decorated so the Telegram
     * slices of issue #18 (#34–#37) and the integration tests can reach
     * the very instance the application was built with.
     */
    telegramClient: TelegramClient;
    /** The injected clock (issue #33); same reasoning as telegramClient. */
    clock: Clock;
  }
}

/** Everything the application needs from its environment. */
export interface AppDependencies {
  /** Drizzle database instance; domain operations query through it. */
  database: AppDatabase;
  /** Source of the authenticated member; see the Telegram-integration slice. */
  memberResolver: MemberResolver;
  /** Root directory the `photos/` tree lives under (issue #24). */
  photoStorageDirectory: string;
  /**
   * Telegram client for chat-membership checks and group notifications
   * (issue #33). Production runs the grammY implementation; tests
   * substitute a fake (decision #15).
   */
  telegramClient: TelegramClient;
  /**
   * Source of "now" for rate limiting and retries (issue #33); injected so
   * sender tests never depend on real time.
   */
  clock: Clock;
  /**
   * Structured JSON logger (issue #33); Fastify writes request logs through
   * it. Typed as Fastify's logger contract, not pino's class, so the
   * application depends on the logger interface only; production injects
   * the pino logger from src/logging/logger.ts.
   */
  logger: FastifyBaseLogger;
}

/**
 * Builds the Fastify application.
 *
 * This is the single composition point of the server: plugins, middleware,
 * and routes are registered here, and both the production entry point and
 * the integration test harness create their application through it.
 *
 * The multipart plugin parses the intake form's file upload; its file-size
 * limit is the photo limit itself, so an oversized upload is rejected by the
 * parser and the route maps it to the stable "photo_too_large" code.
 *
 * The Telegram client and the clock join the composition here (issue #33):
 * they are injected like every other dependency, decorated on the instance
 * for later slices, and never constructed inside the application.
 *
 * @param dependencies Environment services injected into the application.
 * @returns A configured Fastify instance, not yet listening.
 */
export function buildApp(dependencies: AppDependencies): FastifyInstance {
  // The injected pino logger turns Fastify request logging and the error
  // handler's logs into JSON lines (issue #33, decision #16); redaction of
  // the bot token and initData is configured in the logger itself. Fastify
  // takes an existing instance through `loggerInstance`, not `logger`
  // (which only accepts a configuration object).
  const app = Fastify({ loggerInstance: dependencies.logger });
  registerErrorHandling(app);
  registerMemberAuthentication(app, dependencies.memberResolver);
  app.decorate('telegramClient', dependencies.telegramClient);
  app.decorate('clock', dependencies.clock);
  void app.register(multipart, { limits: { fileSize: MAX_PHOTO_BYTES } });
  registerHealthRoute(app);
  registerCurrentMemberRoute(app);
  registerMediaTypeRoutes(app, dependencies.database);
  registerProjectRoutes(app, dependencies.database);
  registerReceiptRoutes(app, dependencies.database, dependencies.photoStorageDirectory);
  return app;
}