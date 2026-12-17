import { describe, expect, it } from 'vitest';
import { createApiClient } from '../../api/api-client.js';
import type { MediaTypeSummary, ProjectSummary } from '../../api/types.js';
import { fetchReferenceDataLists } from './reference-data-lists.js';

/**
 * The справочники screen (issue #54) needs both справочник lists at
 * once: GET /api/media-types and GET /api/projects. These tests pin
 * which endpoints the loader hits and how the payloads are combined —
 * through the real client on a recording fake, so no test reaches the
 * network (the same stance as api/main-screen-data.test.ts).
 */

const INIT_DATA = 'query_id=test&user=%7B%22id%22%3A1%7D&hash=abc';

const PROJECT_FIXTURE: ProjectSummary[] = [
  { id: 1, name: 'Проект А', receiptsCount: 3, photoPath: null },
];

const MEDIA_TYPE_FIXTURE: MediaTypeSummary[] = [
  { id: 1, name: 'диск' },
  { id: 2, name: 'LTO-кассета' },
];

/**
 * Builds a recording fake fetch that answers every request with the
 * fixture for its path, and records the requested paths.
 */
function createRecordingClient(
  requestedPaths: string[],
  answers: Record<string, unknown>,
): ReturnType<typeof createApiClient> {
  return createApiClient(INIT_DATA, async (input: RequestInfo | URL) => {
    const path = String(input);
    requestedPaths.push(path);
    const body = answers[path];
    return new Response(JSON.stringify(body ?? null), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

describe('fetchReferenceDataLists', () => {
  it('loads both справочник lists from their endpoints', async () => {
    const requestedPaths: string[] = [];
    const apiClient = createRecordingClient(requestedPaths, {
      '/api/projects': PROJECT_FIXTURE,
      '/api/media-types': MEDIA_TYPE_FIXTURE,
    });

    const lists = await fetchReferenceDataLists(apiClient);

    expect(requestedPaths).toContain('/api/projects');
    expect(requestedPaths).toContain('/api/media-types');
    expect(lists.projects).toEqual(PROJECT_FIXTURE);
    expect(lists.mediaTypes).toEqual(MEDIA_TYPE_FIXTURE);
  });

  it('rejects when an endpoint fails, so the screen shows one error state', async () => {
    const apiClient = createApiClient(INIT_DATA, async () => {
      return new Response(JSON.stringify({ error: { code: 'unauthenticated', message: 'No' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    });

    await expect(fetchReferenceDataLists(apiClient)).rejects.toThrow();
  });
});