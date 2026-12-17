/**
 * Project name normalization (issue #24, decision #7).
 *
 * Project names are stored as entered but compared in normalized form:
 * lowercase, trimmed, with internal whitespace runs collapsed to a single
 * space. The unique index sits on the normalized form, so two names that
 * differ only in case or spacing are the same project.
 */

/**
 * Returns the normalized form of a project name.
 *
 * @param rawName The name as submitted by the client.
 * @returns Lowercase, trimmed name with internal whitespace collapsed to
 *   single spaces; whitespace-only input normalizes to the empty string.
 */
export function normalizeProjectName(rawName: string): string {
  return rawName.trim().toLowerCase().replace(/\s+/g, ' ');
}