/**
 * Search-text normalization of the registry search (ticket #42,
 * stories 8–9).
 *
 * There is no server-side search (api-surface §3): the client fetches
 * the whole receipts list and filters it in the browser. The query and
 * every searched text — the project name and the именование of a card
 * — meet in this one pure function, so matching is defined on top of
 * the normalized forms and never on raw strings.
 *
 * The documented decisions (ticket #42 leaves the rules to the
 * implementer):
 * - trim leading/trailing whitespace;
 * - collapse every inner whitespace run to a single space (\s covers
 *   spaces, tabs, newlines, and non-breaking spaces, so a pasted
 *   query with odd spaces still matches);
 * - lowercase with the locale-independent toLowerCase — search must
 *   behave the same in every environment;
 * - map ё to е, because Russian writers use ё and е interchangeably
 *   in free text («ёлка» should find «елка»). The server's
 *   project-name normalization (for uniqueness) does not do this;
 *   search tolerance does.
 *
 * Matching itself is substring containment of the normalized query in
 * the normalized target: Russian morphology changes word endings
 * («диск», «диска»), so a substring match covers the inflected forms
 * without stemming.
 */

/** The ё→е mapping applied after lowercasing (Ё lowercases to ё). */
const YO_CHARACTER = 'ё';
const IE_CHARACTER = 'е';

/** Every whitespace run, including tabs, newlines, and non-breaking spaces. */
const WHITESPACE_RUN_PATTERN = /\s+/g;

/**
 * Normalizes one search text: trims, collapses whitespace runs,
 * lowercases, and maps ё to е.
 *
 * @param text The raw search query, project name, or именование.
 * @returns The normalized form; an empty or whitespace-only text
 *   normalizes to the empty string.
 */
export function normalizeSearchText(text: string): string {
  return text
    .trim()
    .replace(WHITESPACE_RUN_PATTERN, ' ')
    .toLowerCase()
    .replaceAll(YO_CHARACTER, IE_CHARACTER);
}