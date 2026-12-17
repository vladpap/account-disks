import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { registerMemberAuthentication, type MemberResolver } from './auth/middleware.js';
import type { AppDatabase } from './db/client.js';
import { MAX_PHOTO_BYTES } from './domain/photos.js';
import { registerErrorHandling } from './error-handler.js';
import { registerAdministratorRoutes } from './routes/administrators.js';
import { registerChangeLogRoutes } from './routes/change-log.js';
import { registerHealthRoute } from './routes/health.js';
import { registerMediaTypeRoutes } from './routes/media-types.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerReceiptAdminRoutes } from './routes/receipts-admin.js';
import { registerReceiptPhotoRoutes } from './routes/receipts-photo.js';
import { registerReceiptRoutes } from './routes/receipts.js';

/** Everything the application needs from its environment. */
export interface AppDependencies {
  /** Drizzle database instance; domain operations query through it. */
  database: AppDatabase;
  /** Source of the authenticated member; see the Telegram-integration slice. */
  memberResolver: MemberResolver;
  /** Root directory the `photos/` tree lives under (issue #24). */
  photoStorageDirectory: string;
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
 * @param dependencies Environment services injected into the application.
 * @returns A configured Fastify instance, not yet listening.
 */
export function buildApp(dependencies: AppDependencies): FastifyInstance {
  const app = Fastify({ logger: false });
  registerErrorHandling(app);
  registerMemberAuthentication(app, dependencies.memberResolver);
  void app.register(multipart, { limits: { fileSize: MAX_PHOTO_BYTES } });
  registerHealthRoute(app);
  registerMediaTypeRoutes(app, dependencies.database);
  registerProjectRoutes(app, dependencies.database);
  registerReceiptRoutes(app, dependencies.database, dependencies.photoStorageDirectory);
  registerReceiptAdminRoutes(app, dependencies.database);
  registerReceiptPhotoRoutes(app, dependencies.database, dependencies.photoStorageDirectory);
  registerAdministratorRoutes(app, dependencies.database);
  registerChangeLogRoutes(app, dependencies.database);
  return app;
}