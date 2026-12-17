/**
 * Display formatting of the server's business dates (spec #19, issue
 * #17 and ticket #41).
 *
 * Business dates are calendar dates produced by the server in the
 * Europe/Moscow zone, stored and sent as 'YYYY-MM-DD' (server/src/domain/dates.ts).
 * The client never re-zones, re-calculates, or restyles them: a business
 * date is shown exactly as the server wrote it. formatBusinessDate is the
 * single pure seam where a business date becomes display text, so the
 * ticket #43 card rows and the #42 date filters both route their dates
 * through it instead of touching raw strings.
 *
 * The function validates the calendar date rather than trusting the
 * input: a value that is not a real 'YYYY-MM-DD' date is a contract
 * breach from the server, and surfacing it as an exception is more
 * honest than silently rendering a broken date.
 */

/** The business-date shape: four-digit year, two-digit month, two-digit day. */
const BUSINESS_DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Days per calendar month for a non-leap year; February is corrected below. */
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/**
 * Formats one server business date for display.
 *
 * The display format is the server business-date format itself: a valid
 * 'YYYY-MM-DD' value comes back unchanged (spec #19: dates are shown as
 * the server's business dates). Anything that is not a real calendar
 * date — a wrong shape, month 13, February 30, a non-leap-year February
 * 29 — is rejected, because the server contract (zod-validated routes,
 * dates produced by todayInMoscow) guarantees only valid dates.
 *
 * @param businessDate The 'YYYY-MM-DD' business date from the server.
 * @returns The display string, equal to the validated input.
 * @throws RangeError When the value is not a valid 'YYYY-MM-DD' calendar date.
 */
export function formatBusinessDate(businessDate: string): string {
  const shapeMatch = BUSINESS_DATE_PATTERN.exec(businessDate);
  if (shapeMatch === null) {
    throw new RangeError(`Not a business date ('YYYY-MM-DD'): ${businessDate}`);
  }

  const year = Number(businessDate.slice(0, 4));
  const month = Number(businessDate.slice(5, 7));
  const day = Number(businessDate.slice(8, 10));

  let daysInMonth = DAYS_IN_MONTH[month - 1] as number;
  if (month === 2 && isLeapYear(year)) {
    daysInMonth = 29;
  }
  if (day > daysInMonth) {
    throw new RangeError(`Not a calendar date in month ${month}: ${businessDate}`);
  }

  return businessDate;
}

/**
 * The Gregorian leap-year rule: every year divisible by 4, except
 * century years not divisible by 400.
 *
 * @param year The four-digit year.
 * @returns True when February of the year has 29 days.
 */
function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}