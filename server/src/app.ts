import Fastify from 'fastify';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { registerMemberAuthentication, type MemberResolver } from './auth/middleware.js';
import type { AppDatabase } from './db/client.js';
import { MAX_PHOTO_BYTES } from './domain/photos.js';
import { registerErrorHandling } from './error-handler.js';
import { createSpaHistoryFallback, registerSpaStaticServing } from './spa/static-serving.js';
import { registerAdministratorRoutes } from './routes/administrators.js';
import { registerChangeLogRoutes } from './routes/change-log.js';
import { registerHealthRoute } from './routes/health.js';
import {
  createDatabaseHealthCheck,
  registerHealthzRoute,
  type DatabaseHealthCheck,
} from './routes/healthz.js';
import { registerCurrentMemberRoute } from './routes/me.js';
import { registerMediaTypeRoutes } from './routes/media-types.js';
import { registerPhotoRoutes } from './routes/photos.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerReceiptAdminRoutes } from './routes/receipts-admin.js';
import { registerReceiptPhotoRoutes } from './routes/receipts-photo.js';
import { registerReceiptRoutes } from './routes/receipts.js';
import { registerSystemStatusRoutes } from './routes/system-status.js';
import type { Clock } from './telegram/clock.js';
import type { TelegramClient } from './telegram/client.js';
import { createOutboxSender, type OutboxSender } from './telegram/outbox-sender.js';
import type { SenderWait } from './telegram/sender-wait.js';

declare module 'fastify' {
  interface FastifyInstance {
    /**
     * The outbox sender worker (issue #36). Built here from the injected
     * dependencies and decorated so the production entry point can drive
     * its drain loop and the integration tests can call runCycle directly.
     */
    outboxSender: OutboxSender;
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
   * Root data directory beside the SQLite database (ticket #68). The
   * backup job (spec #21) writes its marker file here; the system-status
   * endpoint reads it through domain/backup-mark.ts. Production resolves
   * it as path.dirname(DATABASE_PATH) (src/index.ts; default `data/`);
   * the test harness derives it from its temporary directory.
   */
  dataDirectory: string;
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
  /**
   * Pause seam for the outbox sender (issue #37): pacing gaps and 429
   * `retry_after` waits go through it instead of a timer the sender owns.
   * Production injects systemSenderWait; tests inject a wait that records
   * the pauses and advances the injected clock, so no test depends on
   * real time.
   */
  senderWait: SenderWait;
  /**
   * Root directory of the built SPA to serve statically (issue #40, ADR
   * 0001: one process serves the API and the mini app). Optional: when
   * omitted the application serves no static files and keeps its API-only
   * behavior, which is what development without a web build and the test
   * harness use. The production entry point resolves it from the SPA_DIR
   * environment variable (src/index.ts).
   */
  spaDirectory?: string;
  /**
   * Database reachability probe for the /healthz liveness route (ticket
   * #59). Optional: production omits it and the application builds the
   * default `SELECT 1` probe from the injected database; the test harness
   * substitutes a failing check to exercise the 503 contract without
   * breaking the real database.
   */
  databaseHealthCheck?: DatabaseHealthCheck;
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
 * they are injected like every other dependency through AppDependencies and
 * never constructed inside the application. The outbox sender worker
 * (issue #36) is the one subsystem built FROM those dependencies here,
 * because it needs the database, the client, the photo root, the clock, and
 * the logger together; it is the one dependency decorated on the instance,
 * because the production entry point and the tests drive it directly.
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
  // The SPA history fallback (issue #40) joins the not-found pipeline
  // through the error handler's seam: unknown non-API GET requests get
  // the app shell, everything else keeps the structured JSON 404. Without
  // a configured SPA directory the pipeline stays API-only.
  const spaDirectory = dependencies.spaDirectory;
  registerErrorHandling(app, {
    notFoundFallback:
      spaDirectory !== undefined ? createSpaHistoryFallback({ spaDirectory }) : undefined,
  });
  registerMemberAuthentication(app, dependencies.memberResolver);
  // The outbox sender worker (issue #36) is built here from the injected
  // dependencies — the single composition point — so both production and
  // the test harness get the same worker. It performs no I/O on creation;
  // the caller drives runCycle (production loops, tests call directly).
  const outboxSender = createOutboxSender({
    database: dependencies.database,
    telegramClient: dependencies.telegramClient,
    photoStorageDirectory: dependencies.photoStorageDirectory,
    clock: dependencies.clock,
    logger: dependencies.logger,
    senderWait: dependencies.senderWait,
  });
  app.decorate('outboxSender', outboxSender);
  void app.register(multipart, { limits: { fileSize: MAX_PHOTO_BYTES } });
  registerHealthRoute(app);
  // The liveness endpoint (ticket #59) joins /health as a public route:
  // the heartbeat monitor probes it anonymously. The database probe is a
  // dependency so the test harness can substitute a failing one; the
  // sender's activity marker comes from the worker built above.
  registerHealthzRoute(app, {
    databaseCheck:
      dependencies.databaseHealthCheck ?? createDatabaseHealthCheck(dependencies.database),
    sender: outboxSender,
    clock: dependencies.clock,
  });
  registerCurrentMemberRoute(app);
  registerMediaTypeRoutes(app, dependencies.database);
  registerProjectRoutes(app, dependencies.database);
  registerReceiptRoutes(app, dependencies.database, dependencies.photoStorageDirectory);
  registerReceiptAdminRoutes(app, dependencies.database);
  registerReceiptPhotoRoutes(app, dependencies.database, dependencies.photoStorageDirectory);
  registerPhotoRoutes(app, dependencies.photoStorageDirectory);
  registerAdministratorRoutes(app, dependencies.database);
  registerChangeLogRoutes(app, dependencies.database);
  // The system-status slice (ticket #57): the administrator reads the
  // chat-notification statuses of the outbox. Registered before the SPA
  // wildcard so the API route keeps router priority; ticket #68 extends
  // this registrar with the backup-mark read (the data directory joins
  // it as a dependency).
  registerSystemStatusRoutes(app, dependencies.database, dependencies.dataDirectory);
  // Static SPA serving (issue #40) registers last: its wildcard route
  // serves the built mini app at the '/' prefix while the API routes keep
  // router priority; paths without a file fall through to the history
  // fallback wired into the error handler above (see
  // src/spa/static-serving.ts). Without a configured directory the
  // application keeps the API-only behavior.
  if (spaDirectory !== undefined) {
    registerSpaStaticServing(app, { spaDirectory });
  }
  return app;
}