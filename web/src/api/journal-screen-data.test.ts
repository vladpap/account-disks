import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from './api-client.js';
import { fetchJournalScreenData } from './journal-screen-data.js';
import type { ChangeLogEntry, MediaTypeSummary, ProjectSummary } from './types.js';

/**
 * The journal screen (issue #53) needs three endpoints' payloads at
 * once:
 * - GET /api/change-log — the global journal (administrators only);
 * - GET /api/media-types and GET /api/projects — the справочники the
 *   «было → стало» lines join with, so a media type or project edit
 *   shows names instead of raw ids.
 *
 * fetchJournalScreenData is that composition; these tests pin which
 * endpoints it hits, that the session header rides along, how the
 * reference lists become id→name maps, and how failures propagate —
 * through the real client on a recording fake, so no test reaches the
 * network or Telegram (decision #15).
 *
 * The fixtures mirror the server response shapes pinned by
 * server/src/domain/change-log.ts (with the issue #53 authorName),
 * routes/media-types.ts, and routes/projects.ts.
 */

const INIT_DATA = 'query_id=test&user=%7B%22id%22%3A1%7D&hash=abc';

const JOURNAL_FIXTURE: ChangeLogEntry[] = [
  {
    id: 2,
    receiptId: 10,
    timestamp: '2026-12-18T00:45:00.000Z',
    authorId: 47110002,
    authorName: 'Test Member (@admin)',
    action: 'edited',
    field: 'quantity',
    oldValue: '3',
    newValue: '5',
  },
  {
    id: 1,
    receiptId: 10,
    timestamp: '2026-12-17T10:00:00.000Z',
    authorId: 47110001,
    authorName: 'Test Member',
    action: 'created',
    field: null,
    oldValue: null,
    newValue: null,
  },
];

const MEDIA_TYPES_FIXTURE: MediaTypeSummary[] = [
  { id: 1, name: 'диск' },
  { id: 2, name: 'LTO-кассета' },
];

const PROJECTS_FIXTURE: ProjectSummary[] = [
  { id: 7, name: 'Проект А', receiptsCount: 3, photoPath: null },
];

/** Routes each request URL to a canned response and records what was sent. */
function createRoutingFetch(
  responseForUrl: (url: string) => Response,
): { fetchImpl: typeof fetch; requestedUrls: string[] } {
  const requestedUrls: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    requestedUrls.push(String(url));
    // A fresh Response per call: a Response body is single-use.
    return responseForUrl(String(url));
  }) as unknown as typeof fetch;
  return { fetchImpl, requestedUrls };
}

describe('fetchJournalScreenData', () => {
  it('requests the journal and both справочника, then combines their payloads', async () => {
    const { fetchImpl, requestedUrls } = createRoutingFetch((url) => {
      if (url === '/api/change-log') {
        return Response.json(JOURNAL_FIXTURE);
      }
      if (url === '/api/media-types') {
        return Response.json(MEDIA_TYPES_FIXTURE);
      }
      if (url === '/api/projects') {
        return Response.json(PROJECTS_FIXTURE);
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const client = createApiClient(INIT_DATA, fetchImpl);

    const journalScreenData = await fetchJournalScreenData(client);

    expect(requestedUrls.sort()).toEqual(['/api/change-log', '/api/media-types', '/api/projects']);
    expect(journalScreenData.entries).toEqual(JOURNAL_FIXTURE);
    expect(journalScreenData.referenceNames.mediaTypeNameById.get(2)).toBe('LTO-кассета');
    expect(journalScreenData.referenceNames.projectNameById.get(7)).toBe('Проект А');
  });

  it('carries the session header on every request', async () => {
    const recordedHeaders: (string | null)[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      recordedHeaders.push(new Headers(init?.headers).get('x-telegram-init-data'));
      if (url === '/api/change-log') {
        return Response.json(JOURNAL_FIXTURE);
      }
      return Response.json([]);
    }) as unknown as typeof fetch;
    const client = createApiClient(INIT_DATA, fetchImpl);

    await fetchJournalScreenData(client);

    expect(recordedHeaders).toEqual([INIT_DATA, INIT_DATA, INIT_DATA]);
  });

  it('propagates a failed endpoint as an ApiError instead of partial data', async () => {
    const { fetchImpl } = createRoutingFetch((url) => {
      if (url === '/api/change-log') {
        return new Response(
          JSON.stringify({ error: { code: 'forbidden', message: 'Administrator role required' } }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      }
      return Response.json([]);
    });
    const client = createApiClient(INIT_DATA, fetchImpl);

    const failure = await fetchJournalScreenData(client).catch((caught: unknown) => caught);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(403);
    expect((failure as ApiError).code).toBe('forbidden');
  });
});