import { describe, expect, it } from 'vitest';
import { formatInstantForAdminDisplay } from './instant-display.js';

/**
 * The admin screens' instant formatter (spec #20): the change-journal
 * rows (issue #53) and the backup mark of the system status screen
 * (ticket #68) route every instant they show through this function, so
 * its display contract — the UTC instant re-zoned to Europe/Moscow,
 * 'DD.MM.YYYY HH:MM' at minute precision — is pinned here once.
 *
 * The expected strings below are literals written from the spec, not
 * recomputed from the implementation: a test run in any time zone must
 * still pin the Europe/Moscow display of a known UTC instant.
 */

describe('formatInstantForAdminDisplay', () => {
  it('shows the UTC instant in the Europe/Moscow business zone', () => {
    // Moscow is UTC+3 all year (no DST since 2014): 00:45 UTC is 03:45 MSK.
    expect(formatInstantForAdminDisplay('2026-12-18T00:45:00.000Z')).toBe('18.12.2026 03:45');
  });

  it('rolls the calendar day at Moscow midnight, not at UTC midnight', () => {
    // 21:00 UTC on the 17th is already 00:00 on the 18th in Moscow.
    expect(formatInstantForAdminDisplay('2026-12-17T21:00:00.000Z')).toBe('18.12.2026 00:00');
  });

  it('rejects a value that is not a UTC ISO 8601 instant', () => {
    expect(() => formatInstantForAdminDisplay('not-a-timestamp')).toThrow(RangeError);
    expect(() => formatInstantForAdminDisplay('')).toThrow(RangeError);
  });
});