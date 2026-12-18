/**
 * The search and filters of the admin card registry (issue #49,
 * spec #20).
 *
 * The server has no free-text search parameter, and the card list has
 * no pagination, so the screen fetches the whole list — GET
 * /api/receipts, which answers administrators with deleted cards
 * included — and narrows it here, the same client-side pattern the
 * participant registry uses (screens/registry-filters.ts). The search
 * and the filters combine as one AND of card-level predicates:
 *
 * - the search matches the именование or the card's project name
 *   (both normalized with the mini-app's normalizeSearchText — the
 *   ticket pins the registry search semantics to the mini app's);
 * - the project filter keeps the cards of one project (the server's
 *   projectId filter exists for the same cut; the client applies it
 *   over the fetched list so the narrowing stays instant and shares
 *   one tested code path);
 * - the date ranges reuse the participant registry's card-level date
 *   predicate (matchesReceiptDateFilters): inclusive 'YYYY-MM-DD'
 *   bounds, a NULL date never matches an active range.
 *
 * The difference from the participant registry is the point of this
 * screen: deleted cards are NOT skipped — they survive every predicate
 * like any other card and the screen marks them (the registry is the
 * only place where deleted cards are visible at all, and only to
 * administrators — the role gate is server-side).
 */

import type { ProjectSummary, ReceiptListItem } from '../../api/types.js';
import {
  matchesReceiptDateFilters,
  type RegistryDateFilters,
} from '../../screens/registry-filters.js';
import { normalizeSearchText } from '../../screens/search-normalization.js';

/**
 * The active narrowing of the admin registry: the search query in its
 * normalized form ('' deactivates the search), the selected project
 * (undefined selects none), and the date bounds.
 */
export interface AdminRegistryFilters {
  /** The search query, normalized; '' when the search field is empty. */
  readonly normalizedQuery: string;
  /** The selected project's id; undefined when the project filter is off. */
  readonly projectIdFilter: number | undefined;
  /** The intake/handover date bounds (NO_DATE_FILTERS deactivates them). */
  readonly dateFilters: RegistryDateFilters;
}

/**
 * Whether any filter narrows the registry: a non-empty normalized
 * query, a selected project, or at least one set date bound. The
 * screen uses it to tell a filtered-empty list from an empty registry
 * and to offer the reset action.
 *
 * @param filters The current filter state.
 * @returns True when at least one filter is active.
 */
export function hasActiveAdminRegistryFilters(filters: AdminRegistryFilters): boolean {
  return (
    filters.normalizedQuery !== '' ||
    filters.projectIdFilter !== undefined ||
    Object.values(filters.dateFilters).some((bound) => bound !== undefined)
  );
}

/**
 * Filters the admin card list by the search, the project, and the date
 * ranges — one AND of card-level predicates (see the module docstring).
 * Deleted cards are kept: they are the reason this registry exists.
 * The server order (newest first) survives.
 *
 * @param receipts All cards of the registry (GET /api/receipts, newest
 *   first; deleted cards included for administrators).
 * @param projects The project list (GET /api/projects), the name source
 *   of the search and the display join.
 * @param filters The active narrowing (AdminRegistryFilters).
 * @returns The cards passing every active predicate, in server order.
 */
export function filterAdminReceipts(
  receipts: ReceiptListItem[],
  projects: ProjectSummary[],
  filters: AdminRegistryFilters,
): ReceiptListItem[] {
  const projectNameById = new Map<number, string>(
    projects.map((project) => [project.id, project.name]),
  );

  return receipts.filter((receipt) => {
    if (filters.projectIdFilter !== undefined && receipt.projectId !== filters.projectIdFilter) {
      return false;
    }
    if (!matchesReceiptDateFilters(receipt, filters.dateFilters)) {
      return false;
    }
    const projectName = projectNameById.get(receipt.projectId);
    return receiptMatchesAdminSearch(receipt, projectName, filters.normalizedQuery);
  });
}

/**
 * Whether a card satisfies the search: an empty normalized query
 * matches everything; otherwise the именование or the card's project
 * name must contain the query (both in their normalized forms). A card
 * whose project is missing from the project list can still match by
 * именование — the missing name simply never matches.
 */
function receiptMatchesAdminSearch(
  receipt: ReceiptListItem,
  projectName: string | undefined,
  normalizedQuery: string,
): boolean {
  if (normalizedQuery === '') {
    return true;
  }
  return (
    matchesByNaming(receipt, normalizedQuery) ||
    (projectName !== undefined && normalizeSearchText(projectName).includes(normalizedQuery))
  );
}

/**
 * Whether a card's именование contains the normalized query. The
 * именование is optional (null for own_media cards and untitled
 * intakes), so a null never matches.
 */
function matchesByNaming(receipt: ReceiptListItem, normalizedQuery: string): boolean {
  return receipt.naming !== null && normalizeSearchText(receipt.naming).includes(normalizedQuery);
}