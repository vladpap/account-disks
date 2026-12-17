import { z } from 'zod';

/**
 * Client-side own-media form schema (issue #46).
 *
 * The server's ownMediaFormSchema (server/src/routes/receipts.ts) is the
 * source of truth — validation stays on the server (spec #19,
 * Implementation Decisions; #24). This module mirrors the same field
 * names and rules so the own-media sheet can catch mistakes before the
 * multipart request goes out; it is a UX duplication only and must never
 * drift into a second validation authority.
 *
 * The own-media form differs from the intake form exactly as the server
 * schema does:
 * - the project is REQUIRED and references an existing project only —
 *   «свои носители не привязываются к новому проекту» (story 24), so
 *   there is no projectName path and no exactly-one-project refine;
 * - there is no naming field — own media never fills naming
 *   (docs/data-model.md);
 * - the note is the handover note (заметка отдачи): the card is born
 *   «отдан заказчику», handoverDate and the author are set by the server.
 *
 * Multipart delivers every field as a string, so ids and the quantity
 * are coerced exactly like the server coerces them.
 *
 * The photo rules are NOT redefined here: they are the shared upload
 * rules of server/src/domain/photos.ts, hosted in the intake schema
 * module (web/src/intake/intake-schema.ts) and re-exported for this
 * form. For own media the photo is OPTIONAL (story 24, решение #7) — the
 * size and signature rules apply to the chosen photo, but no photo at
 * all is a valid submission.
 */

/**
 * Validation schema for the own-media form fields; mirrors
 * ownMediaFormSchema in server/src/routes/receipts.ts.
 */
export const ownMediaFormSchema = z.object({
  projectId: z.coerce.number().int().min(1),
  mediaTypeId: z.coerce.number().int().min(1),
  quantity: z.coerce.number().int().min(1),
  handoverNote: z.string().optional(),
});

/** The own-media form fields after zod validation. */
export type ValidatedOwnMediaForm = z.infer<typeof ownMediaFormSchema>;

// The photo-upload rules are shared with the intake form and hosted in
// its schema module; re-exported here so the own-media sheet imports the
// whole form contract (schema + photo rules) from one place.
export {
  MAX_PHOTO_BYTES,
  PHOTO_FIELD_NAME,
  detectImageFormat,
  readPhotoHeader,
} from '../intake/intake-schema.js';