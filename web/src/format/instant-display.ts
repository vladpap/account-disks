/**
 * Display formatting of UTC instants on the admin screens (spec #20).
 *
 * Every instant the admin screens shows — the change-journal rows
 * (issue #53, and the card screen's history through the same renderer)
 * and the backup mark of the system status screen (ticket #68) — rides
 * through this single formatter, so every instant reads the same way:
 * the stored UTC ISO 8601 instant is re-zoned to the product's business
 * zone (Europe/Moscow — the same zone the server stamps business dates
 * in, docs/data-model.md) and shown as 'DD.MM.YYYY HH:MM'. Re-zoning
 * an instant for display is the honest presentation: unlike a business
 * date — which format/business-date.ts shows exactly as the server
 * wrote it — an instant is a moment, and the administrator reads the
 * moment in their own clock.
 *
 * Values outside the server's contracts (a timestamp that is not a UTC
 * instant) are contract breaches the server cannot produce; surfacing
 * them as exceptions is more honest than silently rendering a broken
 * timestamp (the same stance as formatBusinessDate).
 */

/**
 * The time zone the admin screens display instants in: the product's
 * business zone (Europe/Moscow year-round, no DST), the zone the
 * server stamps business dates in.
 */
const ADMIN_DISPLAY_TIME_ZONE = 'Europe/Moscow';

/**
 * Formats one UTC instant for display on the admin screens.
 *
 * The stored value is a UTC ISO 8601 instant; the display is its
 * 'DD.MM.YYYY HH:MM' form in the Europe/Moscow business zone (minute
 * precision — the journal is a history, and same-minute entries keep
 * their order from the server).
 *
 * @param timestamp The UTC ISO 8601 timestamp from the server.
 * @returns The display string, e.g. '18.12.2026 03:45'.
 * @throws RangeError When the value is not a parseable date — a server
 *   contract breach.
 */
export function formatInstantForAdminDisplay(timestamp: string): string {
  const instant = new Date(timestamp);
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError(`Not a UTC ISO 8601 timestamp: ${timestamp}`);
  }
  const parts = new Intl.DateTimeFormat('ru-RU', {
    timeZone: ADMIN_DISPLAY_TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const partByType = new Map(parts.map((part) => [part.type, part.value]));
  const day = partByType.get('day');
  const month = partByType.get('month');
  const year = partByType.get('year');
  const hour = partByType.get('hour');
  const minute = partByType.get('minute');
  if (
    day === undefined ||
    month === undefined ||
    year === undefined ||
    hour === undefined ||
    minute === undefined
  ) {
    // Unreachable with a fixed locale and options; typed total anyway.
    throw new Error(`Intl produced no display parts for the timestamp ${timestamp}`);
  }
  return `${day}.${month}.${year} ${hour}:${minute}`;
}