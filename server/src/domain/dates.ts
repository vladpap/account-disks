/**
 * Business dates in Europe/Moscow (issue #24, docs/data-model.md).
 *
 * Receipt business dates (`intake_date`, `handover_date`) are calendar
 * dates in Moscow time, computed independently of the server's time zone;
 * technical timestamps stay UTC elsewhere. The time zone lives here as a
 * named module constant and is never a magic string in route handlers.
 */

/** The time zone every business date is computed in (issue #24). */
export const MOSCOW_TIME_ZONE = 'Europe/Moscow';

/**
 * Reads one named part out of formatted date parts.
 *
 * @param parts The parts produced by Intl.DateTimeFormat.formatToParts.
 * @param type The part type to read, e.g. "year".
 * @returns The part's string value.
 * @throws If the formatter produced no such part (a broken environment).
 */
function readDatePart(
  parts: Intl.DateTimeFormatPart[],
  type: Intl.DateTimeFormatPartTypes,
): string {
  const part = parts.find((candidate) => candidate.type === type);
  if (part === undefined) {
    throw new Error(`Intl.DateTimeFormat produced no "${type}" part`);
  }
  return part.value;
}

/**
 * Returns the calendar date an instant belongs to, in Europe/Moscow.
 *
 * Called without arguments this is «сегодня» in Moscow: the value the
 * intake form stamps on new receipts. The optional argument exists so tests
 * pin exact instants (day boundaries, DST-era transitions) instead of
 * racing the clock.
 *
 * @param instant The moment to convert; defaults to now.
 * @returns The Moscow calendar date as 'YYYY-MM-DD'.
 */
export function todayInMoscow(instant: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MOSCOW_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const year = readDatePart(parts, 'year');
  const month = readDatePart(parts, 'month');
  const day = readDatePart(parts, 'day');
  return `${year}-${month}-${day}`;
}