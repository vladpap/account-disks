/**
 * Mapping from a stored photo path to the URL that serves its bytes
 * (issue #70, needed by ticket #41 thumbnails).
 *
 * The API stores and returns only the relative storage path
 * `photos/<year-month>/<uuid>.<jpg|png>` (server/src/domain/photos.ts).
 * The serving route mirrors the storage tree under the /api prefix:
 * `GET /api/photos/<year-month>/<uuid>.<jpg|png>`
 * (server/src/routes/photos.ts). This function is the single place that
 * knows the mapping, so no screen assembles a photo URL ad hoc.
 *
 * The path needs no URL encoding: the server's storage rule and the
 * serving route's params schema both pin the characters to uuid hex
 * digits, dashes, one dot, and the two accepted extensions.
 */

/** The root folder every stored photo path starts with. */
const PHOTO_STORAGE_ROOT = 'photos/';

/**
 * Builds the serving URL of a stored photo path.
 *
 * @param photoPath The photoPath from an API payload (`photos/<year-month>/<file>`),
 *   or null when the entity has no photo.
 * @returns The same-origin URL that serves the photo bytes (the request
 *   still needs the session header — see the API client's requestBlob),
 *   or null when there is no photo or the path is outside the storage
 *   tree (defensive: the server only produces photos/ paths).
 */
export function photoUrlFromStoragePath(photoPath: string | null): string | null {
  if (photoPath === null || !photoPath.startsWith(PHOTO_STORAGE_ROOT)) {
    return null;
  }
  return `/api/${photoPath}`;
}