import { and, eq, ne } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { HttpError } from '../errors.js';
import { mediaTypes } from '../db/schema.js';

/**
 * Media-type reference operations (issue #30, spec #17 «Справочник типов»):
 * administrators add and rename entries so the reference list matches
 * reality. Deletion is not provided (issue #30, docs/data-model.md): cards
 * reference a type by id, so an obsolete row is harmless and keeping it
 * keeps every existing card readable.
 *
 * Media-type names keep their case — «LTO-кассета» is a display name, not a
 * key — but are trimmed and have internal whitespace runs collapsed before
 * the uniqueness check; the media_types.name UNIQUE index is the schema
 * backstop. Project-name normalization (lowercase, decision #7) does NOT
 * apply here: only project names are normalized.
 */

/** A media type after a successful add or rename (issue #30). */
export interface MediaTypeEntry {
  /** Primary key of the media type; cards reference it. */
  id: number;
  /** Display name as stored: trimmed, whitespace collapsed, case kept. */
  name: string;
}

/** Input of a media-type add (issue #30). */
export interface AddMediaTypeCommand {
  /** Name as submitted; normalized before the uniqueness check. */
  name: string;
}

/** Input of a media-type rename (issue #30). */
export interface RenameMediaTypeCommand {
  /** Id of the media type to rename. */
  mediaTypeId: number;
  /** New name as submitted; same normalization and duplicate rule as add. */
  name: string;
}

/**
 * Returns the normalized form of a media-type name.
 *
 * Private to this module: the add and rename operations below are its only
 * callers, so the normalization rule cannot leak into another slice.
 *
 * @param rawName The name as submitted by the administrator.
 * @returns Trimmed name with internal whitespace runs collapsed to single
 *   spaces; case is kept (display name); whitespace-only input normalizes
 *   to the empty string.
 */
function normalizeMediaTypeName(rawName: string): string {
  return rawName.trim().replace(/\s+/g, ' ');
}

/**
 * Adds a media type to the reference list (issue #30).
 *
 * Runs in one transaction so the uniqueness check and the insert cannot
 * interleave with another request; the UNIQUE index is the backstop.
 *
 * @param database The database to write into.
 * @param command The name to add.
 * @returns The created entry with its new id.
 * @throws HttpError 400 "invalid_media_type_name" when the name is empty
 *   after normalization, 409 "duplicate_media_type_name" when the name
 *   duplicates an existing entry after normalization.
 */
export function addMediaType(database: AppDatabase, command: AddMediaTypeCommand): MediaTypeEntry {
  return database.transaction((tx) => {
    const name = normalizeMediaTypeName(command.name);
    if (name === '') {
      throw new HttpError(400, 'invalid_media_type_name', 'Media type name is empty');
    }

    const duplicate = tx
      .select({ id: mediaTypes.id })
      .from(mediaTypes)
      .where(eq(mediaTypes.name, name))
      .get();
    if (duplicate !== undefined) {
      throw new HttpError(409, 'duplicate_media_type_name', `A media type named "${name}" already exists`);
    }

    const insertResult = tx.insert(mediaTypes).values({ name }).run();
    return { id: Number(insertResult.lastInsertRowid), name };
  });
}

/**
 * Renames a media type (issue #30).
 *
 * The uniqueness check excludes the entry being renamed, so renaming to the
 * entry's own name succeeds. Cards keep referencing the same id, so a
 * rename rewrites no card.
 *
 * @param database The database to write into.
 * @param command The entry to rename and its new name.
 * @returns The renamed entry.
 * @throws HttpError 404 "media_type_not_found" for a missing entry,
 *   400 "invalid_media_type_name" when the name is empty after
 *   normalization, 409 "duplicate_media_type_name" when the name duplicates
 *   another entry after normalization.
 */
export function renameMediaType(
  database: AppDatabase,
  command: RenameMediaTypeCommand,
): MediaTypeEntry {
  return database.transaction((tx) => {
    const existing = tx
      .select({ id: mediaTypes.id })
      .from(mediaTypes)
      .where(eq(mediaTypes.id, command.mediaTypeId))
      .get();
    if (existing === undefined) {
      // 404 follows the path convention (see src/errors.ts): the media type
      // is named in the request path and does not exist. The body-side
      // reference check in domain/receipts.ts answers the same code with 400.
      throw new HttpError(
        404,
        'media_type_not_found',
        `Media type ${command.mediaTypeId} does not exist`,
      );
    }

    const name = normalizeMediaTypeName(command.name);
    if (name === '') {
      throw new HttpError(400, 'invalid_media_type_name', 'Media type name is empty');
    }

    const duplicate = tx
      .select({ id: mediaTypes.id })
      .from(mediaTypes)
      .where(and(eq(mediaTypes.name, name), ne(mediaTypes.id, command.mediaTypeId)))
      .get();
    if (duplicate !== undefined) {
      throw new HttpError(409, 'duplicate_media_type_name', `A media type named "${name}" already exists`);
    }

    tx.update(mediaTypes).set({ name }).where(eq(mediaTypes.id, command.mediaTypeId)).run();
    return { id: existing.id, name };
  });
}