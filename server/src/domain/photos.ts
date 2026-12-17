import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Photo rules at intake (issue #24, docs/data-model.md).
 *
 * One photo per receipt card, stored on the VPS disk under
 * `photos/<year-month>/<uuid>.<extension>`: a folder per month and a uuid
 * file name exclude collisions. Only jpeg and png are accepted, up to
 * 10 MB — the same limit the Telegram Bot API enforces for photo messages,
 * so the intake notification can always carry the photo (decision #9).
 * Formats are identified by file signature, not by the client-declared
 * content type, which anyone can set to anything.
 */

/** Largest accepted photo size in bytes: 10 MB (decision #9). */
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

/** The image formats the intake form accepts. */
export type ImageFormat = 'jpeg' | 'png';

/** First three bytes shared by every JPEG file (JFIF, Exif, ...). */
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

/** The full eight-byte PNG signature. */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** File extension each accepted format is stored under. */
const EXTENSION_BY_FORMAT: Record<ImageFormat, string> = {
  jpeg: 'jpg',
  png: 'png',
};

/**
 * Identifies an image buffer by its file signature.
 *
 * @param bytes The uploaded photo bytes.
 * @returns 'jpeg' or 'png' when the buffer starts with that format's
 *   signature, null for anything else (including empty or truncated files).
 */
export function detectImageFormat(bytes: Buffer): ImageFormat | null {
  if (bytes.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)) {
    return 'jpeg';
  }
  if (bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return 'png';
  }
  return null;
}

/**
 * Builds the disk-relative path a photo is stored under.
 *
 * @param intakeDate The business intake date ('YYYY-MM-DD', Europe/Moscow);
 *   its year-month selects the folder.
 * @param format The detected image format; selects the file extension.
 * @returns A relative path `photos/<year-month>/<uuid>.<ext>`.
 */
export function buildPhotoRelativePath(intakeDate: string, format: ImageFormat): string {
  const yearMonth = intakeDate.slice(0, 7);
  return `photos/${yearMonth}/${randomUUID()}.${EXTENSION_BY_FORMAT[format]}`;
}

/**
 * Writes photo bytes to the storage root under the relative path.
 *
 * Creates the year-month folder if it does not exist yet.
 *
 * @param storageRoot Absolute directory the `photos/` tree lives under.
 * @param relativePath The `photos/<year-month>/<uuid>.<ext>` path from
 *   buildPhotoRelativePath.
 * @param bytes The validated photo bytes.
 * @throws The underlying fs error when the write fails (disk full, no
 *   permission); the unified error handler answers 500.
 */
export function savePhotoFile(storageRoot: string, relativePath: string, bytes: Buffer): void {
  const absolutePath = path.join(storageRoot, relativePath);
  mkdirSync(path.dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, bytes);
}

/**
 * Removes a photo file, ignoring "already gone".
 *
 * Used to roll back the file when the intake transaction that references it
 * fails, so a rejected request leaves no orphan on disk.
 *
 * @param storageRoot Absolute directory the `photos/` tree lives under.
 * @param relativePath The relative path returned by buildPhotoRelativePath.
 * @throws The underlying fs error when removal fails for a reason other than
 *   the file being absent; callers treating this as best-effort cleanup
 *   should not let it mask the original failure.
 */
export function removePhotoFile(storageRoot: string, relativePath: string): void {
  rmSync(path.join(storageRoot, relativePath), { force: true });
}

/** Reports whether an fs error means "no such file or directory". */
function isNoSuchFileError(error: unknown): boolean {
  return error instanceof Error && (error as { code?: unknown }).code === 'ENOENT';
}

/**
 * Reads the bytes of a photo file stored under the relative path — the
 * read counterpart of savePhotoFile (issue #70, photo serving).
 *
 * The serving route treats "no file on disk" as a normal outcome (it
 * answers 404 "photo_not_found"), so the absence is reported as null
 * rather than a thrown exception; every other fs failure is re-thrown and
 * the unified error handler answers 500.
 *
 * @param storageRoot Absolute directory the `photos/` tree lives under.
 * @param relativePath The `photos/<year-month>/<uuid>.<ext>` path to read.
 * @returns The file bytes, or null when no file exists under the path.
 * @throws The underlying fs error when the read fails for a reason other
 *   than the file being absent (permissions, I/O error).
 */
export function readPhotoFile(storageRoot: string, relativePath: string): Buffer | null {
  try {
    return readFileSync(path.join(storageRoot, relativePath));
  } catch (error) {
    if (isNoSuchFileError(error)) {
      return null;
    }
    throw error;
  }
}