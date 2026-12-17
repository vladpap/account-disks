import { z } from 'zod';

/**
 * Client-side name schema for the справочники screen (issue #54).
 *
 * The server's body schemas are the source of truth — validation stays
 * on the server (spec #17/#20, Implementation Decisions): both the
 * project rename (projectRenameBodySchema in server/src/routes/projects.ts)
 * and the media-type add/rename (mediaTypeNameBodySchema in
 * server/src/routes/media-types.ts) accept `{ name: z.string().trim().min(1) }`.
 * This module mirrors that one rule so the screen catches an empty or
 * whitespace-only name before the request goes out; it is a UX
 * duplication only and must never drift into a second validation
 * authority (the same stance as intake/intake-schema.ts).
 */

/**
 * Validation schema for the reference-data name body; mirrors
 * projectRenameBodySchema and mediaTypeNameBodySchema on the server.
 * The name is trimmed, then required to be non-empty — a whitespace-only
 * name fails here exactly as it fails the server's normalized-uniqueness
 * rules (server/src/domain/project-names.ts).
 */
export const referenceNameSchema = z.object({
  name: z.string().trim().min(1),
});

/** The reference-data name body after zod validation. */
export type ValidatedReferenceName = z.infer<typeof referenceNameSchema>;