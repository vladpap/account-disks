import { describe, expect, it } from 'vitest';
import { formatBusinessDate } from './business-date.js';

/**
 * The mini app shows the server's business dates ('YYYY-MM-DD',
 * Europe/Moscow — issue #17) and never invents its own calendar view
 * (spec #19: «Даты отображаются как бизнес-даты сервера; форматирующая
 * логика — чистая функция»). formatBusinessDate is that pure function:
 * it is the single seam where a business date becomes display text, so
 * its contract — what counts as a valid business date and what comes
 * back — is pinned here (ticket #41 acceptance: «Юнит-тест
 * форматирования бизнес-даты»).
 *
 * The expected values are the spec's own examples and calendar facts
 * (leap years, month lengths), not a recomputation of the code.
 */

describe('formatBusinessDate', () => {
  it('returns a valid business date unchanged, in the server format', () => {
    // The display format IS the server business-date format: the client
    // never converts, re-zones, or restyles the date (spec #19).
    expect(formatBusinessDate('2026-12-17')).toBe('2026-12-17');
    expect(formatBusinessDate('2024-01-01')).toBe('2024-01-01');
    expect(formatBusinessDate('2026-09-30')).toBe('2026-09-30');
  });

  it('accepts the last day of every month length, including leap February', () => {
    expect(formatBusinessDate('2024-02-29')).toBe('2024-02-29'); // 2024 is a leap year
    expect(formatBusinessDate('2026-02-28')).toBe('2026-02-28'); // 2026 is not
    expect(formatBusinessDate('2026-12-31')).toBe('2026-12-31');
    expect(formatBusinessDate('2026-04-30')).toBe('2026-04-30'); // April ends on the 30th
  });

  it('rejects a malformed string instead of rendering a broken date', () => {
    const malformedValues = [
      '',
      '2026-12', // no day
      '2026-12-17-03-00', // extra segments
      '26-12-17', // two-digit year
      '2026-1-2', // unpadded month and day
      '2026/12/17', // slashes
      '2026-12-17T00:00:00Z', // a timestamp, not a business date
      '17.12.2026', // display-style input is not the server format
      'abcd-ef-gh',
    ];
    for (const malformedValue of malformedValues) {
      expect(() => formatBusinessDate(malformedValue)).toThrow(RangeError);
    }
  });

  it('rejects out-of-range months and days the server would never store', () => {
    const impossibleDates = [
      '2026-00-10', // month 00
      '2026-13-01', // month 13
      '2026-12-00', // day 00
      '2026-12-32', // day past the month end
      '2026-02-30', // February never reaches the 30th
      '2026-04-31', // April ends on the 30th
    ];
    for (const impossibleDate of impossibleDates) {
      expect(() => formatBusinessDate(impossibleDate)).toThrow(RangeError);
    }
  });

  it('rejects February 29 in a non-leap year and accepts it in a leap year', () => {
    // The Gregorian leap rule: every 4 years, except centuries not
    // divisible by 400.
    expect(() => formatBusinessDate('2026-02-29')).toThrow(RangeError); // 2026 not divisible by 4
    expect(() => formatBusinessDate('2100-02-29')).toThrow(RangeError); // century, not /400
    expect(formatBusinessDate('2000-02-29')).toBe('2000-02-29'); // century, but /400
    expect(formatBusinessDate('2028-02-29')).toBe('2028-02-29');
  });
});