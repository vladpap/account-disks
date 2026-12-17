import { describe, expect, it } from 'vitest';
import { backupMarkView, NO_BACKUPS_DISPLAY_TEXT } from './backup-display.js';

/**
 * The «backup от <дата>» block mapping (ticket #68): the pure seam
 * between the API payload and the Russian line the screen renders.
 *
 * The server answers null for every honest no-backup case (no marker
 * file, unreadable file, corrupt content — the reader of
 * server/src/domain/backup-mark.ts turns all of them into null), so
 * the web mapping has exactly two states: a valid UTC ISO 8601 mark,
 * and the honest «бэкапов не было». Corrupt content never reaches the
 * screen as text; the null state covers it.
 *
 * The date convention follows the admin screens' single instant
 * formatter (format/instant-display.ts): the UTC instant is re-zoned
 * to Europe/Moscow and shown as 'DD.MM.YYYY HH:MM' through
 * formatInstantForAdminDisplay — one formatter for every instant the
 * admin screens show.
 */

describe('backupMarkView', () => {
  it('shows «backup от <дата>» with the mark re-zoned to Europe/Moscow', () => {
    // 10:00 UTC is 13:00 in Europe/Moscow (UTC+3, no DST in December).
    const view = backupMarkView('2026-12-17T10:00:00.000Z');

    expect(view.hasBackup).toBe(true);
    expect(view.displayText).toBe('backup от 17.12.2026 13:00');
  });

  it('re-zones a mark that crosses midnight into the next Moscow day', () => {
    // 21:30 UTC is 00:30 the NEXT day in Europe/Moscow — the re-zoning
    // must not silently keep the UTC calendar day.
    const view = backupMarkView('2026-12-17T21:30:00.000Z');

    expect(view.hasBackup).toBe(true);
    expect(view.displayText).toBe('backup от 18.12.2026 00:30');
  });

  it('renders the honest «бэкапов не было» state for a null mark', () => {
    // null covers no marker, unreadable marker, and corrupt content —
    // a normal state, never an error banner (the ticket pins this).
    const view = backupMarkView(null);

    expect(view.hasBackup).toBe(false);
    expect(view.displayText).toBe(NO_BACKUPS_DISPLAY_TEXT);
    expect(view.displayText).toBe('бэкапов не было');
  });
});