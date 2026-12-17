/**
 * Data loading of the journal screen (issue #53, spec #20, glossary:
 * «журнал изменений»).
 *
 * The screen needs three endpoints' payloads at once:
 * - GET /api/change-log — the global journal across every card
 *   (administrators only; the server enforces the role, the screen is
 *   the interface, never the guard);
 * - GET /api/media-types and GET /api/projects — the справочники the
 *   «было → стало» lines join with, so a media type or project edit
 *   shows names instead of raw ids.
 *
 * All three requests ride the same session client (x-telegram-init-data
 * on every request) and run in parallel; a failure of any of them
 * rejects the whole load — the screen has no meaningful partial state,
 * so the caller shows one error state with a retry (the same contract
 * as fetchProjectScreenData).
 */

import type { ChangeLogReferenceNames } from '../admin/journal-format.js';
import type { ApiClient } from './api-client.js';
import type { ChangeLogEntry, MediaTypeSummary, ProjectSummary } from './types.js';

/** The combined payloads the journal screen renders. */
export interface JournalScreenData {
  /** The journal entries, newest first; one row each. */
  readonly entries: ChangeLogEntry[];
  /** The справочник id→name maps the «было → стало» lines join with. */
  readonly referenceNames: ChangeLogReferenceNames;
}

/**
 * Loads everything the journal screen shows in one round trip pair.
 *
 * @param apiClient The session client (initData header attached).
 * @returns The journal entries and the справочник name maps.
 * @throws ApiError When any endpoint fails (the first failure wins).
 */
export async function fetchJournalScreenData(apiClient: ApiClient): Promise<JournalScreenData> {
  const [entries, mediaTypes, projects] = await Promise.all([
    apiClient.request<ChangeLogEntry[]>('/api/change-log'),
    apiClient.request<MediaTypeSummary[]>('/api/media-types'),
    apiClient.request<ProjectSummary[]>('/api/projects'),
  ]);
  return {
    entries,
    referenceNames: {
      mediaTypeNameById: new Map(mediaTypes.map((mediaType) => [mediaType.id, mediaType.name])),
      projectNameById: new Map(projects.map((project) => [project.id, project.name])),
    },
  };
}