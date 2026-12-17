import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireMember } from '../auth/middleware.js';
import { readPhotoFile } from '../domain/photos.js';
import { HttpError } from '../errors.js';

/**
 * Photo serving (issue #70): GET /api/photos/<year-month>/<uuid>.<ext>
 * delivers the bytes of a stored photo to an authenticated member.
 *
 * The URL mirrors the storage tree: a photoPath `photos/<year-month>/<file>`
 * is served from `/api/photos/<year-month>/<file>` — the client strips the
 * `photos/` prefix. One scheme covers both a receipt card photo and a
 * project thumbnail, because both are photoPath values of the same tree.
 *
 * The route lives under the /api prefix instead of the root `/`, so the SPA
 * history-fallback of ticket #40 never shadows it, and it carries the same
 * initData authentication as every other /api route: without the
 * x-telegram-init-data header the standard 401 "unauthenticated" answers.
 *
 * Path validation is strict by construction. Both params must match the
 * storage rule exactly — a year-month folder (`YYYY-MM`) and a uuid `.jpg`
 * or `.png` file name — so no traversal (`../`, absolute paths,
 * percent-encoded variants) can reach a file outside the `photos/` tree,
 * even after Fastify decodes the params: the patterns admit no slash, no
 * dot outside the single extension, and no other character.
 *
 * Malformed paths answer 400 "validation_failed" through the unified error
 * handler — the errors.ts convention: a broken reference inside the request
 * is a 400, while a missing resource is a 404. Paths that do not match the
 * route shape at all (a wrong segment count) keep answering the standard
 * 404 "not_found": unknown-route behavior is unchanged. A well-formed path
 * whose file is not on disk answers 404 "photo_not_found".
 *
 * Cache headers: the uuid file name makes the bytes immutable — a replaced
 * photo is stored under a new uuid and a new URL — so the response may be
 * cached; "private" keeps authenticated photo bytes out of shared caches.
 */

/**
 * Path-params schema pinning the route to the storage tree shape: a
 * year-month folder and a uuid file name with a jpeg or png extension.
 * A zod failure here becomes 400 "validation_failed" with per-param
 * details through the unified error handler.
 */
const photoParamsSchema = z.object({
  yearMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  fileName: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png)$/),
});

/** The content type each accepted photo extension is served under. */
const CONTENT_TYPE_BY_EXTENSION: Record<'jpg' | 'png', string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
};

/**
 * Photo cache lifetime in seconds: 24 hours. The uuid file name makes
 * the bytes immutable — a replaced photo is stored under a new uuid and
 * a new URL — so the browser may keep the file for a full day without
 * risk of serving stale bytes; "private" keeps authenticated photo
 * bytes out of shared caches.
 */
const PHOTO_CACHE_MAX_AGE_SECONDS = 86400;

/**
 * Registers the photo-serving route (issue #70).
 *
 * @param app The Fastify instance to register the route on.
 * @param photoStorageDirectory Root directory the `photos/` tree lives under.
 */
export function registerPhotoRoutes(app: FastifyInstance, photoStorageDirectory: string): void {
  app.get('/api/photos/:yearMonth/:fileName', { preHandler: requireMember }, async (request, reply) => {
    const { yearMonth, fileName } = photoParamsSchema.parse(request.params);

    const photoBytes = readPhotoFile(photoStorageDirectory, `photos/${yearMonth}/${fileName}`);
    if (photoBytes === null) {
      throw new HttpError(404, 'photo_not_found', 'No photo is stored under the requested path');
    }

    // The params schema pinned the extension to jpg or png, so the lookup
    // above is total.
    const extension = fileName.slice(fileName.lastIndexOf('.') + 1) as 'jpg' | 'png';
    return reply
      .header('Content-Type', CONTENT_TYPE_BY_EXTENSION[extension])
      .header('Cache-Control', `private, max-age=${PHOTO_CACHE_MAX_AGE_SECONDS}, immutable`)
      .status(200)
      .send(photoBytes);
  });
}