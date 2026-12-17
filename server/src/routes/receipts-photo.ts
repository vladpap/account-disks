import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireAdmin, requireAuthenticatedMember } from '../auth/middleware.js';
import type { AppDatabase } from '../db/client.js';
import { HttpError } from '../errors.js';
import { todayInMoscow } from '../domain/dates.js';
import {
  MAX_PHOTO_BYTES,
  buildPhotoRelativePath,
  detectImageFormat,
  removePhotoFile,
  savePhotoFile,
} from '../domain/photos.js';
import { replaceReceiptPhoto } from '../domain/receipts-photo.js';
import { receiptIdParamsSchema } from './id-params.js';

/**
 * The photo-replacement route (issue #32, spec #17 «Фото»):
 * POST /api/receipts/:id/photo stores a new photo for a card under the
 * same month/uuid rule as the intake — ≤ 10 MB, jpeg or png by file
 * signature — points the card at it, records the «photo_replaced» change-
 * log entry, and removes the old file from disk after the commit. The
 * route is administrator-only (requireAdmin, 403 "forbidden" for
 * participants); a missing card answers 404 "receipt_not_found" through
 * the domain operation. A soft-deleted card accepts the replacement:
 * administrator card operations work on deleted cards (see the unified
 * rule in domain/receipts.ts editReceipt).
 *
 * The file-handling order mirrors the intake route: the validated photo
 * hits the disk BEFORE the transaction (the transaction stores its
 * relative path), a failed transaction removes the freshly written file
 * (best-effort), and the old file is removed only after the commit — so a
 * failed replacement never leaves an orphan, and a successful one never
 * removes a file the card may still point at.
 */

/** Multipart part name that carries the photo file; same as the intake form. */
const PHOTO_FIELD_NAME = 'photo';

/** The @fastify/multipart error code for a file over the configured limit. */
const REQUEST_FILE_TOO_LARGE_CODE = 'FST_REQ_FILE_TOO_LARGE';

/** Reports whether an error is the multipart plugin's file-size error. */
function isRequestFileTooLargeError(error: unknown): boolean {
  return error instanceof Error && (error as { code?: unknown }).code === REQUEST_FILE_TOO_LARGE_CODE;
}

/**
 * Consumes a multipart photo-replacement request into the photo bytes.
 *
 * Every part is consumed as it arrives (an unconsumed file stream would
 * stall the parser). The replacement carries the photo and nothing else:
 * text fields are consumed and ignored, a file part that is not the photo
 * is rejected, and a second photo part is a validation error — the same
 * strictness as the intake collector.
 *
 * @param request The incoming multipart request.
 * @returns The collected photo bytes.
 * @throws HttpError 413 "photo_too_large" over the size limit;
 *   400 "photo_required" when no photo part was sent;
 *   400 "validation_failed" for extra file parts or duplicate photos.
 */
async function collectReplacementPhoto(request: FastifyRequest): Promise<Buffer> {
  const photoBuffers: Buffer[] = [];

  try {
    for await (const part of request.parts()) {
      if (part.type === 'field') {
        // The replacement form carries no text fields; the part is
        // consumed so the parser never stalls on it.
        continue;
      }
      if (part.fieldname !== PHOTO_FIELD_NAME) {
        throw new HttpError(400, 'validation_failed', `Unexpected file part "${part.fieldname}"`);
      }
      photoBuffers.push(await part.toBuffer());
    }
  } catch (error) {
    if (isRequestFileTooLargeError(error)) {
      throw new HttpError(413, 'photo_too_large', `Photo must be ${MAX_PHOTO_BYTES} bytes or smaller`);
    }
    throw error;
  }

  const photoBytes = photoBuffers[0];
  if (photoBytes === undefined) {
    throw new HttpError(400, 'photo_required', 'A photo is required to replace the card photo');
  }
  if (photoBuffers.length > 1) {
    throw new HttpError(400, 'validation_failed', 'The form carries exactly one photo');
  }
  return photoBytes;
}

/**
 * Registers the photo-replacement route (issue #32).
 *
 * POST /api/receipts/:id/photo accepts the administrator's replacement
 * photo as multipart/form-data with a single «photo» part. The new file is
 * stored under `photos/<year-month>/<uuid>.<ext>` where the year-month is
 * the CURRENT month at replacement time (issue #32 decision: the month
 * folder follows the replacement, not the card's old photo), and the card
 * update plus the «photo_replaced» change-log entry share one transaction.
 * After the commit, the old file is removed from disk when it differs from
 * the new one; when the transaction fails, the freshly written file is
 * removed instead (best-effort, mirroring the intake rollback).
 *
 * @param app The Fastify instance to register the route on.
 * @param database The Drizzle instance the domain operation queries.
 * @param photoStorageDirectory Root directory the `photos/` tree lives under.
 */
export function registerReceiptPhotoRoutes(
  app: FastifyInstance,
  database: AppDatabase,
  photoStorageDirectory: string,
): void {
  app.post('/api/receipts/:id/photo', { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = receiptIdParamsSchema.parse(request.params);

    if (!request.isMultipart()) {
      throw new HttpError(
        415,
        'unsupported_media_type',
        'The photo replacement expects a multipart/form-data request',
      );
    }

    const photoBytes = await collectReplacementPhoto(request);
    const imageFormat = detectImageFormat(photoBytes);
    if (imageFormat === null) {
      throw new HttpError(400, 'photo_unsupported_type', 'Photo must be a jpeg or png image');
    }

    // One «now» per request: the month folder is the current month at
    // replacement time (issue #32 decision), not the month of the photo
    // being replaced.
    const replacementDate = todayInMoscow();
    const newPhotoPath = buildPhotoRelativePath(replacementDate, imageFormat);
    savePhotoFile(photoStorageDirectory, newPhotoPath, photoBytes);

    let result;
    try {
      result = replaceReceiptPhoto(database, {
        receiptId: id,
        photoPath: newPhotoPath,
        author: requireAuthenticatedMember(request),
      });
    } catch (error) {
      // Mirror of the intake rollback: the rejected replacement must not
      // leave its new file behind. Best-effort — a failing removal must
      // not mask the original error.
      try {
        removePhotoFile(photoStorageDirectory, newPhotoPath);
      } catch {
        // Intentionally swallowed; see the comment above.
      }
      throw error;
    }

    // The old file leaves the disk only after the commit, so a failed
    // replacement never removes the file the card may still point at.
    // Best-effort as well: the replacement succeeded, so a cleanup failure
    // must not turn the answer into an error.
    const previousPhotoPath = result.previousPhotoPath;
    if (previousPhotoPath !== null && previousPhotoPath !== result.card.photoPath) {
      try {
        removePhotoFile(photoStorageDirectory, previousPhotoPath);
      } catch {
        // Intentionally swallowed; see the comment above.
      }
    }

    return reply.status(200).send(result.card);
  });
}