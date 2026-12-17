import { formatInstantForAdminDisplay } from '../../format/instant-display.js';

/**
 * The «backup от <дата>» block mapping (ticket #68, spec #20, story
 * 20): the pure seam between the API payload and the Russian line the
 * system-status screen renders above the notifications table.
 *
 * The server has already turned every dishonest case into null (the
 * reader of server/src/domain/backup-mark.ts answers null for a
 * missing, unreadable, or corrupt marker — the honest «бэкапов не
 * было» state, never an error), so this mapping has exactly two
 * states: a valid UTC ISO 8601 mark, and null.
 *
 * The date convention rides the admin screens' single instant formatter
 * (format/instant-display.ts, formatInstantForAdminDisplay): the UTC
 * instant is re-zoned to the product's business zone (Europe/Moscow)
 * and shown as 'DD.MM.YYYY HH:MM'. The backup mark is an instant like
 * every other timestamp the admin screens show, so one formatter keeps
 * every instant reading the same way; GLOSSARY.md has no backup term
 * of its own, and the ticket's wording «backup от <дата>» / «бэкапов
 * не было» is used verbatim.
 */

/** The honest no-backup line (the ticket's own wording); not an error. */
export const NO_BACKUPS_DISPLAY_TEXT = 'бэкапов не было';

/** The display state of the «backup от <дата>» block. */
export interface BackupMarkView {
  /**
   * True when the backup job left a readable mark at least once;
   * false is the honest no-backup state, not a failure.
   */
  readonly hasBackup: boolean;
  /**
   * The Russian line the block renders: «backup от DD.MM.YYYY HH:MM»
   * (Europe/Moscow) for a mark, or «бэкапов не было» for null.
   */
  readonly displayText: string;
}

/**
 * Maps the backup mark of GET /api/system-status/backup onto the
 * block's display state.
 *
 * @param lastBackupAt The UTC ISO 8601 mark from the server, or null
 *   for every honest no-backup case (no marker file, unreadable file,
 *   corrupt content).
 * @returns The display state: «backup от <дата>» for a mark, the
 *   honest «бэкапов не было» line for null.
 * @throws RangeError When the mark is not a parseable UTC instant —
 *   a server contract breach (the server reader validates the format,
 *   so the API cannot produce one; the same stance as
 *   formatInstantForAdminDisplay).
 */
export function backupMarkView(lastBackupAt: string | null): BackupMarkView {
  if (lastBackupAt === null) {
    return { hasBackup: false, displayText: NO_BACKUPS_DISPLAY_TEXT };
  }
  return {
    hasBackup: true,
    displayText: `backup от ${formatInstantForAdminDisplay(lastBackupAt)}`,
  };
}