/**
 * The media-type reference list route (issue #39): a read-only GET over the
 * media_types table shared by the mini app and the admin web CRM.
 */
import type { FastifyInstance } from 'fastify';
import { asc } from 'drizzle-orm';
import { requireMember } from '../auth/middleware.js';
import type { AppDatabase } from '../db/client.js';
import { mediaTypes } from '../db/schema.js';

/** One row of the media-type reference list (issue #39). */
export interface MediaTypeSummary {
  /** Primary key of the media type; the intake form submits this id. */
  id: number;
  /** Display name, e.g. «диск» (glossary: "Носитель"). */
  name: string;
}

/**
 * Registers the media-type reference list route (issue #39).
 *
 * GET /api/media-types answers with every media type in id order (the seed
 * order for the four defaults, append order for later additions). Writing
 * entries is administrator-only work owned by other tickets; this route is
 * read-only. Reading requires an authenticated member — participants and
 * administrators alike (issue #39). The `/api` prefix keeps API routes
 * separate from the SPA routes the server will host in one process
 * (ADR 0001, issue #40).
 *
 * @param app The Fastify instance to register the route on.
 * @param database The Drizzle instance to query.
 */
export function registerMediaTypeRoutes(app: FastifyInstance, database: AppDatabase): void {
  app.get('/api/media-types', { preHandler: requireMember }, async (): Promise<MediaTypeSummary[]> => {
    return database
      .select({ id: mediaTypes.id, name: mediaTypes.name })
      .from(mediaTypes)
      .orderBy(asc(mediaTypes.id))
      .all();
  });
}