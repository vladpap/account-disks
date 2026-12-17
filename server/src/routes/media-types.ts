/**
 * Media-type reference routes: the read-only list (issue #39) shared by the
 * mini app and the admin web CRM, and the administrator-only add and rename
 * operations (issue #30) that keep the reference list matching reality.
 * There is no delete operation: cards reference a type by id, so an
 * obsolete row is harmless (docs/data-model.md).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { asc } from 'drizzle-orm';
import { requireAdmin, requireMember } from '../auth/middleware.js';
import type { AppDatabase } from '../db/client.js';
import { addMediaType, renameMediaType, type MediaTypeEntry } from '../domain/media-types.js';
import { mediaTypes } from '../db/schema.js';

/** One row of the media-type reference list (issue #39). */
export interface MediaTypeSummary {
  /** Primary key of the media type; the intake form submits this id. */
  id: number;
  /** Display name, e.g. «диск» (glossary: "Носитель"). */
  name: string;
}

/**
 * Validation schema for the media-type name body (issue #30). The name is
 * required; the domain trims it, collapses whitespace, and checks
 * uniqueness. Case is kept — «LTO-кассета»-style names are display names.
 * Unknown fields are ignored, like on every other route.
 */
const mediaTypeNameBodySchema = z.object({
  name: z.string().trim().min(1),
});

/** Path-params schema for the media-type rename route. */
const mediaTypeIdParamsSchema = z.object({
  id: z.coerce.number().int().min(1),
});

/**
 * Registers the media-type reference routes (issues #30, #39).
 *
 * GET /api/media-types answers with every media type in id order (the seed
 * order for the four defaults, append order for later additions). Reading
 * requires an authenticated member — participants and administrators alike
 * (issue #39). The `/api` prefix keeps API routes separate from the SPA
 * routes the server will host in one process (ADR 0001, issue #40).
 *
 * POST /api/media-types adds a reference entry and
 * PATCH /api/media-types/:id renames one; both are administrator-only
 * (requireAdmin guard) and validate the name through the domain rules
 * (issue #30). There is deliberately no DELETE operation: cards reference a
 * type by id, so an obsolete row is harmless (docs/data-model.md).
 *
 * @param app The Fastify instance to register the routes on.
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

  // POST /api/media-types adds a reference entry (issue #30): the new type
  // appends to the list; the name is trimmed and whitespace-collapsed but
  // keeps its case (display name), and an exact duplicate after
  // normalization is rejected with 409 "duplicate_media_type_name".
  app.post(
    '/api/media-types',
    { preHandler: requireAdmin },
    async (request, reply): Promise<MediaTypeEntry> => {
      const { name } = mediaTypeNameBodySchema.parse(request.body ?? {});
      const mediaType = addMediaType(database, { name });
      return reply.status(201).send(mediaType);
    },
  );

  // PATCH /api/media-types/:id renames a reference entry (issue #30);
  // administrator-only like the add, same validation and duplicate rule
  // (excluding the entry itself), 404 "media_type_not_found" for an
  // unknown id. Cards keep referencing the same id, so no card is rewritten.
  app.patch(
    '/api/media-types/:id',
    { preHandler: requireAdmin },
    async (request, reply): Promise<MediaTypeEntry> => {
      const { id } = mediaTypeIdParamsSchema.parse(request.params);
      const { name } = mediaTypeNameBodySchema.parse(request.body ?? {});
      const mediaType = renameMediaType(database, { mediaTypeId: id, name });
      return reply.status(200).send(mediaType);
    },
  );
}