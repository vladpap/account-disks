import { describe, expect, it } from 'vitest';
import { MOSCOW_TIME_ZONE, todayInMoscow } from '../src/domain/dates.js';

/**
 * «Сегодня» в Europe/Moscow (issue #24): business dates are calendar dates
 * in Moscow time, independent of the server's time zone (docs/data-model.md).
 *
 * The expected dates below are literals verified against the system tz
 * database (`zdump -v Europe/Moscow` and `TZ=Europe/Moscow date`), so they
 * come from an independent source of truth, not from the implementation.
 * The set covers the current fixed UTC+3 regime, the day boundary, and the
 * historical DST-era transitions of Europe/Moscow (spring-forward 2011-03-27
 * into permanent UTC+4, fall-back 2014-10-26 into permanent UTC+3).
 */
interface MoscowDateCase {
  /** The instant under test, as a UTC ISO 8601 string. */
  instantUtc: string;
  /** The Moscow calendar date the instant belongs to. */
  expectedMoscowDate: string;
  /** Why this instant matters; shown in the test title. */
  note: string;
}

const MOSCOW_DATE_CASES: MoscowDateCase[] = [
  {
    instantUtc: '2026-12-17T20:59:59Z',
    expectedMoscowDate: '2026-12-17',
    note: 'last second before Moscow midnight (UTC+3)',
  },
  {
    instantUtc: '2026-12-17T21:00:00Z',
    expectedMoscowDate: '2026-12-18',
    note: 'Moscow midnight rolls the business date (UTC+3)',
  },
  {
    instantUtc: '2026-01-01T00:00:00Z',
    expectedMoscowDate: '2026-01-01',
    note: 'UTC new year is already Moscow new year (local 03:00)',
  },
  {
    instantUtc: '2014-10-25T19:59:59Z',
    expectedMoscowDate: '2014-10-25',
    note: 'eve of the 2014 fall-back transition (local 23:59:59 UTC+4)',
  },
  {
    instantUtc: '2014-10-25T20:00:00Z',
    expectedMoscowDate: '2014-10-26',
    note: 'local midnight of the fall-back day (UTC+4)',
  },
  {
    instantUtc: '2014-10-25T21:00:00Z',
    expectedMoscowDate: '2014-10-26',
    note: 'hour before the 22:00Z fall-back; local 01:00 still on the UTC+4 offset',
  },
  {
    instantUtc: '2011-03-26T20:59:59Z',
    expectedMoscowDate: '2011-03-26',
    note: 'eve of the 2011 spring-forward transition (local 23:59:59 UTC+3)',
  },
  {
    instantUtc: '2011-03-26T21:00:00Z',
    expectedMoscowDate: '2011-03-27',
    note: 'local midnight before the spring-forward',
  },
  {
    instantUtc: '2011-03-27T00:30:00Z',
    expectedMoscowDate: '2011-03-27',
    note: 'after the spring-forward, permanent UTC+4 era begins (local 04:30)',
  },
  {
    instantUtc: '2012-01-01T12:00:00Z',
    expectedMoscowDate: '2012-01-01',
    note: 'winter inside the permanent UTC+4 era (local 16:00)',
  },
  {
    instantUtc: '2012-06-01T12:00:00Z',
    expectedMoscowDate: '2012-06-01',
    note: 'summer inside the permanent UTC+4 era (local 16:00)',
  },
];

describe('today in Europe/Moscow', () => {
  it.each(MOSCOW_DATE_CASES)(
    'maps $instantUtc to $expectedMoscowDate ($note)',
    ({ instantUtc, expectedMoscowDate }) => {
      expect(todayInMoscow(new Date(instantUtc))).toBe(expectedMoscowDate);
    },
  );

  it('returns a YYYY-MM-DD string for the current instant', () => {
    expect(todayInMoscow()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('names the Moscow time zone as a module constant', () => {
    expect(MOSCOW_TIME_ZONE).toBe('Europe/Moscow');
  });

  it('computes the Moscow date regardless of the server time zone', () => {
    // 2026-12-17T10:00:00Z is 2026-12-17 13:00 in Moscow, but already
    // 2026-12-18 in Pacific/Kiritimati (UTC+14) and still 2026-12-16 in
    // Pacific/Midway (UTC-11): the three zones disagree on the calendar
    // date, so a local-time leak would change the result.
    const instant = new Date('2026-12-17T10:00:00Z');
    const originalTimeZone = process.env.TZ;
    try {
      process.env.TZ = 'Pacific/Kiritimati';
      expect(todayInMoscow(instant)).toBe('2026-12-17');
      process.env.TZ = 'Pacific/Midway';
      expect(todayInMoscow(instant)).toBe('2026-12-17');
    } finally {
      if (originalTimeZone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = originalTimeZone;
      }
    }
  });
});