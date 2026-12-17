/**
 * The registry search and filters of the main screen (ticket #42,
 * stories 8–10).
 *
 * The server has no search parameter and no segment filter
 * (api-surface §3), and the receipts list has no pagination, so the
 * client fetches the whole list and filters it here. Search, date
 * bounds, and the «В наличии / Отдан заказчику» segment combine as one
 * AND of card-level predicates: a card must pass the search (project
 * name or именование), every active date range, and belong to the
 * current segment. A project row survives when it has at least one
 * card passing every predicate — the same qualification rule the
 * segment alone uses (project-segments.ts).
 *
 * Story 9 rides along: a card that matched by именование carries its
 * naming (the original text, not the normalized form) into its
 * project's row, so the participant sees which project holds the
 * found carrier and can jump to it.
 *
 * Date-range decision (ticket #42): the server offers intakeDateFrom/
 * To and handoverDateFrom/To query params, but the main screen already
 * holds the whole list, and the search and the segment are client-side
 * by design — filtering the dates client-side keeps one data path, one
 * filtering implementation to test, and instant narrowing without a
 * refetch per date change. The client reproduces the server's range
 * semantics exactly: bounds are inclusive 'YYYY-MM-DD' comparisons
 * (lexicographic order equals chronological order for that format),
 * and a NULL date never matches a range.
 */

import type { ProjectSummary, ReceiptListItem } from '../api/types.js';
import { formatBusinessDate } from '../format/business-date.js';
import { isReceiptInSegment, type SegmentValue } from './project-segments.js';
import { normalizeSearchText } from './search-normalization.js';

/**
 * The date bounds of the registry filter: one pair per business date,
 * both bounds inclusive; an unset bound leaves the date unconstrained.
 * The values are 'YYYY-MM-DD' business dates like the card's own.
 */
export interface RegistryDateFilters {
  readonly intakeDateFrom: string | undefined;
  readonly intakeDateTo: string | undefined;
  readonly handoverDateFrom: string | undefined;
  readonly handoverDateTo: string | undefined;
}

/** The «no date filter» state: every bound unset. */
export const NO_DATE_FILTERS: RegistryDateFilters = {
  intakeDateFrom: undefined,
  intakeDateTo: undefined,
  handoverDateFrom: undefined,
  handoverDateTo: undefined,
};

/**
 * One project row of the filtered registry: the project itself plus
 * what the search and filters found inside it.
 */
export interface MatchedProjectRow {
  /** The project the row represents (the row navigates to it). */
  readonly project: ProjectSummary;
  /**
   * The distinct именование of the project's cards that matched the
   * search by именование (story 9), original text, first occurrence
   * first. Empty when nothing matched by именование — the row may
   * still survive on a project-name match.
   */
  readonly matchedNamings: string[];
  /**
   * How many of the project's cards pass every active predicate in
   * the current segment — the count the row's meta line reports while
   * a filter is active.
   */
  readonly matchedReceiptCount: number;
}

/** Accumulates the per-project match data while scanning the cards. */
interface ProjectMatchAccumulator {
  matchedNamings: string[];
  matchedReceiptCount: number;
}

/**
 * Whether any filter narrows the registry: a non-empty normalized
 * search query or at least one set date bound. The screen uses it to
 * tell a filtered-empty list from a segment without projects.
 *
 * @param normalizedQuery The search query in its normalized form
 *   ('' when the search field is empty).
 * @param dateFilters The current date bounds.
 * @returns True when at least one filter is active.
 */
export function hasActiveRegistryFilters(
  normalizedQuery: string,
  dateFilters: RegistryDateFilters,
): boolean {
  return normalizedQuery !== '' || isAnyDateBoundSet(dateFilters);
}

/**
 * Whether a card survives the active date ranges.
 *
 * Each business date is checked against its own pair of bounds; a card
 * must satisfy every active pair. A NULL date never matches a range
 * (the server's semantics — an own_media card has no intake date, an
 * in-stock card has no handover date).
 *
 * @param receipt The card to check.
 * @param dateFilters The active date bounds.
 * @returns True when the card passes every active range.
 */
export function matchesReceiptDateFilters(
  receipt: ReceiptListItem,
  dateFilters: RegistryDateFilters,
): boolean {
  return (
    matchesDateBounds(receipt.intakeDate, dateFilters.intakeDateFrom, dateFilters.intakeDateTo) &&
    matchesDateBounds(
      receipt.handoverDate,
      dateFilters.handoverDateFrom,
      dateFilters.handoverDateTo,
    )
  );
}

/**
 * Filters the project list by the search query, the date bounds, and
 * the segment — one AND of card-level predicates (see the module
 * docstring). The returned rows keep the project list order.
 *
 * @param projects The project list (server order: name ASC).
 * @param receipts All visible cards (GET /api/receipts, newest first).
 * @param segment The selected segment value.
 * @param normalizedQuery The search query in its normalized form
 *   ('' deactivates the search).
 * @param dateFilters The active date bounds (NO_DATE_FILTERS deactivates them).
 * @returns One row per project with at least one card passing every
 *   predicate in the segment, carrying the story-9 именование and the
 *   filtered card count.
 */
export function filterRegistryProjects(
  projects: ProjectSummary[],
  receipts: ReceiptListItem[],
  segment: SegmentValue,
  normalizedQuery: string,
  dateFilters: RegistryDateFilters,
): MatchedProjectRow[] {
  const projectNameById = new Map<number, string>(
    projects.map((project) => [project.id, project.name]),
  );
  const matchesByProjectId = new Map<number, ProjectMatchAccumulator>();

  for (const receipt of receipts) {
    if (receipt.deletedAt !== null) {
      continue; // Deleted cards qualify nothing (the counter excludes them too).
    }
    if (!isReceiptInSegment(receipt, segment)) {
      continue;
    }
    if (!matchesReceiptDateFilters(receipt, dateFilters)) {
      continue;
    }
    const projectName = projectNameById.get(receipt.projectId);
    if (!receiptMatchesSearch(receipt, projectName, normalizedQuery)) {
      continue;
    }

    const accumulator = matchesByProjectId.get(receipt.projectId) ?? {
      matchedNamings: [],
      matchedReceiptCount: 0,
    };
    accumulator.matchedReceiptCount += 1;
    if (
      normalizedQuery !== '' &&
      receiptMatchesByNaming(receipt, normalizedQuery) &&
      receipt.naming !== null &&
      !accumulator.matchedNamings.includes(receipt.naming)
    ) {
      accumulator.matchedNamings.push(receipt.naming);
    }
    matchesByProjectId.set(receipt.projectId, accumulator);
  }

  const rows: MatchedProjectRow[] = [];
  for (const project of projects) {
    const accumulator = matchesByProjectId.get(project.id);
    if (accumulator !== undefined) {
      rows.push({
        project,
        matchedNamings: accumulator.matchedNamings,
        matchedReceiptCount: accumulator.matchedReceiptCount,
      });
    }
  }
  return rows;
}

/**
 * Whether a card satisfies the search: an empty normalized query
 * matches everything; otherwise the именование or the card's project
 * name must contain the query (both in their normalized forms).
 */
function receiptMatchesSearch(
  receipt: ReceiptListItem,
  projectName: string | undefined,
  normalizedQuery: string,
): boolean {
  if (normalizedQuery === '') {
    return true;
  }
  return (
    receiptMatchesByNaming(receipt, normalizedQuery) ||
    (projectName !== undefined && normalizeSearchText(projectName).includes(normalizedQuery))
  );
}

/**
 * Whether a card's именование contains the normalized query. The именование
 * is optional (null for own_media cards and untitled intakes), so a null
 * never matches.
 */
function receiptMatchesByNaming(receipt: ReceiptListItem, normalizedQuery: string): boolean {
  return receipt.naming !== null && normalizeSearchText(receipt.naming).includes(normalizedQuery);
}

/**
 * Whether a business date lies inside one inclusive bound pair.
 *
 * An unset pair lets any date through, NULL dates and dates that are
 * not real business dates never match an active range, and the
 * comparison is lexicographic — chronological order for 'YYYY-MM-DD'.
 */
function matchesDateBounds(
  businessDate: string | null,
  from: string | undefined,
  to: string | undefined,
): boolean {
  if (from === undefined && to === undefined) {
    return true; // No active range: every date passes, NULL included.
  }
  if (businessDate === null || !isUsableBusinessDate(businessDate)) {
    return false; // A NULL date never matches a range (server semantics).
  }
  if (from !== undefined && businessDate < from) {
    return false;
  }
  return to === undefined || businessDate <= to;
}

/**
 * Whether a string is a real business date, validated by the shared
 * formatBusinessDate seam. The server contract guarantees valid dates;
 * a contract breach excludes the card from a narrowed list rather
 * than crashing the render (the screen's error state belongs to load
 * failures, not to filtering).
 */
function isUsableBusinessDate(businessDate: string): boolean {
  try {
    formatBusinessDate(businessDate);
    return true;
  } catch {
    return false;
  }
}

/** Whether at least one date bound is set. */
function isAnyDateBoundSet(dateFilters: RegistryDateFilters): boolean {
  return Object.values(dateFilters).some((bound) => bound !== undefined);
}