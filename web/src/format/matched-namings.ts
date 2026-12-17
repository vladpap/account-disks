/**
 * The story-9 presentation of the registry search (ticket #42).
 *
 * When a receipt matches by именование, the project row must say which
 * именование was found, so the participant can jump to the project the
 * carrier lives in. This module owns that phrasing — the «Найдено: …»
 * line and the cap on how many matches a single row lists — as a pure
 * function, so the screen only passes data in and text out.
 */

/** How many matched именование a single row lists before it counts the rest. */
const MAX_LISTED_MATCHED_NAMINGS = 3;

/** The prefix that marks the line as the search result (GLOSSARY «Именование»). */
const MATCHED_NAMINGS_PREFIX = 'Найдено:';

/** The separator between listed именование — the app's list separator. */
const NAMINGS_SEPARATOR = ' · ';

/**
 * Formats the matched именование of one project as a row description.
 *
 * Lists up to three именование separated by « · », then, when there are
 * more, the count of the ones left out («и ещё N»). An empty list
 * formats to the empty string: the caller only calls this when at
 * least one именование matched, but the function stays total.
 *
 * @param matchedNamings The matched именование of one project, first
 *   occurrence first (the receipts arrive newest first).
 * @returns The «Найдено: …» row description, or '' for an empty list.
 */
export function formatMatchedNamings(matchedNamings: readonly string[]): string {
  if (matchedNamings.length === 0) {
    return '';
  }

  const listedCount = Math.min(matchedNamings.length, MAX_LISTED_MATCHED_NAMINGS);
  const listedNamings = matchedNamings.slice(0, listedCount).join(NAMINGS_SEPARATOR);

  if (matchedNamings.length <= MAX_LISTED_MATCHED_NAMINGS) {
    return `${MATCHED_NAMINGS_PREFIX} ${listedNamings}`;
  }

  const remainingCount = matchedNamings.length - listedCount;
  return `${MATCHED_NAMINGS_PREFIX} ${listedNamings} и ещё ${remainingCount}`;
}