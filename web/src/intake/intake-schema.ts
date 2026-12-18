import { z } from 'zod';

/**
 * Client-side intake form schema and photo rules (issue #45).
 *
 * The server's intakeFormSchema (server/src/routes/receipts.ts) is the
 * source of truth — validation stays on the server (spec #19,
 * Implementation Decisions; #24). This module mirrors the same field
 * names and rules so the intake sheet can catch mistakes before the
 * multipart request goes out; it is a UX duplication only and must never
 * drift into a second validation authority.
 *
 * Multipart delivers every field as a string, so ids and the quantity
 * are coerced exactly like the server coerces them. The project is
 * referenced by exactly one of projectId (existing) or projectName (new,
 * created on the spot — story 18).
 *
 * The photo rules mirror server/src/domain/photos.ts: one photo, at most
 * 10 MB, jpeg or png identified by file signature — never by the
 * client-declared content type, which anyone can set to anything.
 */

/**
 * Validation schema for the intake form fields; mirrors
 * intakeFormSchema in server/src/routes/receipts.ts.
 */
export const intakeFormSchema = z
  .object({
    projectId: z.coerce.number().int().min(1).optional(),
    projectName: z.string().trim().min(1).optional(),
    mediaTypeId: z.coerce.number().int().min(1),
    quantity: z.coerce.number().int().min(1),
    naming: z.string().optional(),
    intakeNote: z.string().optional(),
  })
  .refine((form) => (form.projectId === undefined) !== (form.projectName === undefined), {
    message: 'Provide exactly one of projectId or projectName',
  });

/** The intake form fields after zod validation. */
export type ValidatedIntakeForm = z.infer<typeof intakeFormSchema>;

/**
 * The multipart part name the photo travels under; mirrors
 * PHOTO_FIELD_NAME in server/src/routes/receipts.ts — the server rejects
 * any other file part name.
 */
export const PHOTO_FIELD_NAME = 'photo';

/** Largest accepted photo size in bytes: 10 MB; mirrors MAX_PHOTO_BYTES. */
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

/** The image formats the intake form accepts; mirrors server/src/domain/photos.ts. */
export type ImageFormat = 'jpeg' | 'png';

/** First three bytes shared by every JPEG file (JFIF, Exif, ...). */
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;

/** The full eight-byte PNG signature. */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/**
 * Identifies an image by its file-signature prefix, mirroring
 * detectImageFormat in server/src/domain/photos.ts.
 *
 * @param headerBytes The first bytes of the file (at least 8 bytes for
 *   a confident answer; a shorter buffer only ever matches a prefix).
 * @returns 'jpeg' or 'png' when the bytes start with that format's
 *   signature, null for anything else (including empty buffers).
 */
export function detectImageFormat(headerBytes: Uint8Array): ImageFormat | null {
  const startsWith = (signature: readonly number[]): boolean =>
    signature.length <= headerBytes.length &&
    signature.every((byte, index) => headerBytes[index] === byte);
  if (startsWith(JPEG_SIGNATURE)) {
    return 'jpeg';
  }
  if (startsWith(PNG_SIGNATURE)) {
    return 'png';
  }
  return null;
}

/** Number of leading bytes read to identify the photo format. */
const PHOTO_HEADER_BYTES = PNG_SIGNATURE.length;

/**
 * Reads the signature prefix of a photo file for detectImageFormat.
 *
 * @param file The chosen photo file.
 * @returns The first PHOTO_HEADER_BYTES bytes of the file.
 */
export async function readPhotoHeader(file: File): Promise<Uint8Array> {
  const headerBuffer = await file.slice(0, PHOTO_HEADER_BYTES).arrayBuffer();
  return new Uint8Array(headerBuffer);
}