import type { ApiClient } from '../../api/api-client.js';
import type { MediaTypeSummary, ProjectSummary } from '../../api/types.js';

/**
 * Data loading of the справочники screen (issue #54).
 *
 * The screen shows both справочник lists at once:
 * - GET /api/projects — the project list with the receipt count the
 *   rows display;
 * - GET /api/media-types — the media-type list the rows display.
 *
 * Both requests ride the same session client (x-telegram-init-data on
 * every request) and run in parallel; a failure of either rejects the
 * whole load — the screen has no meaningful partial state, so the
 * caller shows one error state with a retry (the same contract as
 * api/main-screen-data.ts). The load feeds useScreenData, whose
 * refresh-bus subscription makes every save refetch both lists at
 * once (решение #5).
 */

/** The combined справочник lists the screen renders. */
export interface ReferenceDataLists {
  /** The project list, ordered by name ASC (the server's order). */
  readonly projects: ProjectSummary[];
  /** The media-type list, ordered by id (the server's order). */
  readonly mediaTypes: MediaTypeSummary[];
}

/**
 * Loads both справочник lists in one round-trip pair.
 *
 * @param apiClient The session client (initData header attached).
 * @returns The project list and the media-type list.
 * @throws ApiError When either endpoint fails (the first failure wins).
 */
export async function fetchReferenceDataLists(apiClient: ApiClient): Promise<ReferenceDataLists> {
  const [projects, mediaTypes] = await Promise.all([
    apiClient.request<ProjectSummary[]>('/api/projects'),
    apiClient.request<MediaTypeSummary[]>('/api/media-types'),
  ]);
  return { projects, mediaTypes };
}