/**
 * Data loading of the main screen (ticket #41, spec #19 variant B).
 *
 * The screen needs two endpoints' payloads at once:
 * - GET /api/projects — the project list (name, receipt count,
 *   thumbnail path), the list's rows;
 * - GET /api/receipts — the whole-registry «в наличии» counter (the
 *   pinned summary line, decision #5) and the card list the segment
 *   control filters projects by (statuses are derived client-side;
 *   the server has no segment filter, by design).
 *
 * Both requests ride the same session client (x-telegram-init-data on
 * every request) and run in parallel; a failure of either rejects the
 * whole load — the screen has no meaningful partial state, so the
 * caller shows one error state with a retry.
 */

import type { ApiClient } from './api-client.js';
import type { InStockCounter, ProjectSummary, ReceiptListItem, ReceiptListResponse } from './types.js';

/** The combined payloads the main screen renders. */
export interface MainScreenData {
  /** The project list, ordered by name ASC (the server's order). */
  readonly projects: ProjectSummary[];
  /** All visible cards, newest first; drives the segment derivation. */
  readonly receipts: ReceiptListItem[];
  /** The whole-registry «в наличии» counter; filter-independent. */
  readonly counter: InStockCounter;
}

/**
 * Loads everything the main screen shows in one round trip pair.
 *
 * @param apiClient The session client (initData header attached).
 * @returns The project list, the card list, and the «в наличии» counter.
 * @throws ApiError When either endpoint fails (the first failure wins).
 */
export async function fetchMainScreenData(apiClient: ApiClient): Promise<MainScreenData> {
  const [projects, receiptList] = await Promise.all([
    apiClient.request<ProjectSummary[]>('/api/projects'),
    apiClient.request<ReceiptListResponse>('/api/receipts'),
  ]);
  return {
    projects,
    receipts: receiptList.receipts,
    counter: receiptList.counter,
  };
}