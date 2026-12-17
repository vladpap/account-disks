import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The backup-mark read (ticket #68, spec #20, story 20, decision #14).
 *
 * THE MARKER-FILE CONVENTION (the backup job of spec #21 adopts it;
 * this module is the reader that defines it):
 *
 * - File name: `last-backup.txt` ({@link BACKUP_MARK_FILE_NAME}),
 *   directly inside the data directory.
 * - Content: a single line — the UTC ISO 8601 instant of the last
 *   successful backup, e.g. `2026-12-18T01:30:00.000Z`. Surrounding
 *   whitespace (including a trailing newline) is tolerated and trimmed.
 * - Data directory: production resolves it as `path.dirname(
 *   DATABASE_PATH)` (src/index.ts; default `data/`), the test harness
 *   derives it from its temporary directory next to the database file.
 *
 * Honest-by-design read (the ticket pins this): a missing file, an
 * unreadable file, and content that is not a UTC ISO 8601 instant all
 * answer null — the screen's «бэкапов не было» state — never an error.
 * A broken marker must not look like a broken system; the administrator
 * sees the absence of backups and nothing more.
 *
 * This is the sibling of domain/system-status.ts (which stays the
 * domain read of the notification slice): the backup mark is a file
 * read, not a database read, so it gets its own module and joins the
 * same /api/system-status route family (routes/system-status.ts).
 * Nothing in the CRM writes this file — the backup job owns the write.
 */

/**
 * The marker-file name of the convention above. The backup job writes
 * the timestamp of every successful backup into this file, overwriting
 * it; the system-status endpoint reads it.
 */
export const BACKUP_MARK_FILE_NAME = 'last-backup.txt';

/**
 * The shape a valid marker content must have: a UTC ISO 8601 instant
 * (`YYYY-MM-DDTHH:MM:SS`, optional fractional seconds, `Z`). The
 * pattern rejects the loose strings `Date` also accepts (a bare year,
 * a locale date), so only the convention's own format passes.
 */
const UTC_ISO_8601_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

/**
 * The answer body of GET /api/system-status/backup (ticket #68).
 */
export interface SystemStatusBackupMark {
  /**
   * The UTC ISO 8601 timestamp of the last successful backup, exactly
   * as the marker file holds it; null when there is no readable mark
   * — no file, unreadable file, or corrupt content (the honest
   * «бэкапов не было» state, never an error).
   */
  lastBackupAt: string | null;
}

/**
 * Reads the last successful backup timestamp from the data directory.
 *
 * @param dataDirectory The data directory holding the marker file
 *   (production: `path.dirname(DATABASE_PATH)`; the test harness: its
 *   temporary directory).
 * @returns The trimmed UTC ISO 8601 timestamp when the marker file
 *   holds a valid instant; null for every honest no-backups case —
 *   missing file, unreadable file, or content outside the convention.
 *   Never throws: the read answers the screen's honest state.
 */
export function readBackupMark(dataDirectory: string): string | null {
  let rawContent: string;
  try {
    rawContent = readFileSync(path.join(dataDirectory, BACKUP_MARK_FILE_NAME), 'utf8');
  } catch {
    // Missing (ENOENT) or unreadable (EACCES, EISDIR, ...): the system
    // has no readable backup mark, which is the honest state.
    return null;
  }

  const mark = rawContent.trim();
  if (!UTC_ISO_8601_PATTERN.test(mark)) {
    return null;
  }
  // The pattern already guarantees the shape; the parse rejects the
  // calendar-invalid instants the regex lets through (2026-02-30, ...).
  const instant = new Date(mark);
  if (Number.isNaN(instant.getTime())) {
    return null;
  }
  return mark;
}