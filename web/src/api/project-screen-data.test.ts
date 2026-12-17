import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from './api-client.js';
import { fetchProjectScreenData, parseProjectIdParam } from './project-screen-data.js';
import type { MediaTypeSummary, ProjectSummary, ReceiptListItem } from './types.js';

/**
 * The project screen needs three endpoints' payloads at once
 * (ticket #43, stories 11 and 14):
 * - GET /api/receipts?projectId=… — the project's cards (no
 *   pagination; the segment reshapes them client-side);
 * - GET /api/projects — the project's name for the header (there is
 *   no single-project endpoint, so the list is the source);
 * - GET /api/media-types — the справочник the card rows join with
 *   for the media type name.
 *
 * fetchProjectScreenData is that composition; these tests pin which
 * endpoints it hits (including the projectId query parameter), that
 * the session header rides along, how the project is picked out of
 * the list, and how failures propagate — through the real client on a
 * recording fake, so no test reaches the network or Telegram
 * (decision #15).
 *
 * The fixtures mirror the server response shapes pinned by
 * server/src/routes/receipts.ts, projects.ts, and media-types.ts.
 */

const INIT_DATA = 'query_id=test&user=%7B%22id%22%3A1%7D&hash=abc';

const PROJECT_FIXTURE: ProjectSummary[] = [
  { id: 1, name: 'Проект А', receiptsCount: 3, photoPath: null },
  { id: 7, name: 'Проект Ж', receiptsCount: 1, photoPath: null },
];

const RECEIPT_FIXTURE: ReceiptListItem = {
  id: 10,
  kind: 'intake',
  mediaTypeId: 1,
  quantity: 2,
  projectId: 7,
  naming: null,
  intakeDate: '2026-12-01',
  intakeAuthorId: 42,
  intakeNote: null,
  handoverDate: null,
  handoverAuthorId: null,
  handoverNote: null,
  photoPath: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  deletedAt: null,
  authorName: 'Иван Петров (@ivan)',
};

const MEDIA_TYPES_FIXTURE: MediaTypeSummary[] = [
  { id: 1, name: 'диск' },
  { id: 2, name: 'LTO-кассета' },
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

describe('parseProjectIdParam', () => {
  it('accepts a positive integer route parameter', () => {
    expect(parseProjectIdParam('7')).toBe(7);
    expect(parseProjectIdParam('007')).toBe(7);
  });

  it('rejects everything that is not a positive integer', () => {
    expect(parseProjectIdParam(undefined)).toBeNull();
    expect(parseProjectIdParam('')).toBeNull();
    expect(parseProjectIdParam('0')).toBeNull();
    expect(parseProjectIdParam('-3')).toBeNull();
    expect(parseProjectIdParam('7.9')).toBeNull();
    expect(parseProjectIdParam('abc')).toBeNull();
    expect(parseProjectIdParam('7abc')).toBeNull();
  });
});

describe('fetchProjectScreenData', () => {
  it('requests the project list, the project cards, and the справочник, then combines their payloads', async () => {
    const { fetchImpl, requestedUrls } = createRoutingFetch((url) => {
      if (url === '/api/projects') {
        return Response.json(PROJECT_FIXTURE);
      }
      if (url === '/api/receipts?projectId=7') {
        return Response.json({ receipts: [RECEIPT_FIXTURE], counter: { receiptsInStock: 1, projectsInStock: 1 } });
      }
      if (url === '/api/media-types') {
        return Response.json(MEDIA_TYPES_FIXTURE);
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const client = createApiClient(INIT_DATA, fetchImpl);

    const projectScreenData = await fetchProjectScreenData(client, 7);

    expect(requestedUrls.sort()).toEqual(['/api/media-types', '/api/projects', '/api/receipts?projectId=7']);
    expect(projectScreenData.project).toEqual(PROJECT_FIXTURE[1]);
    expect(projectScreenData.receipts).toEqual([RECEIPT_FIXTURE]);
    expect(projectScreenData.mediaTypes).toEqual(MEDIA_TYPES_FIXTURE);
  });

  it('carries the session header on every request', async () => {
    const recordedHeaders: (string | null)[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      recordedHeaders.push(new Headers(init?.headers).get('x-telegram-init-data'));
      if (url === '/api/projects') {
        return Response.json(PROJECT_FIXTURE);
      }
      if (url === '/api/receipts?projectId=7') {
        return Response.json({ receipts: [], counter: { receiptsInStock: 0, projectsInStock: 0 } });
      }
      return Response.json(MEDIA_TYPES_FIXTURE);
    }) as unknown as typeof fetch;
    const client = createApiClient(INIT_DATA, fetchImpl);

    await fetchProjectScreenData(client, 7);

    expect(recordedHeaders).toEqual([INIT_DATA, INIT_DATA, INIT_DATA]);
  });

  it('reports the project as not found when the list has no such project', async () => {
    const { fetchImpl } = createRoutingFetch((url) => {
      if (url === '/api/projects') {
        return Response.json([PROJECT_FIXTURE[0]]);
      }
      if (url === '/api/receipts?projectId=7') {
        return Response.json({ receipts: [], counter: { receiptsInStock: 0, projectsInStock: 0 } });
      }
      return Response.json(MEDIA_TYPES_FIXTURE);
    });
    const client = createApiClient(INIT_DATA, fetchImpl);

    const projectScreenData = await fetchProjectScreenData(client, 7);

    expect(projectScreenData.project).toBeNull();
  });

  it('propagates a failed endpoint as an ApiError instead of partial data', async () => {
    const { fetchImpl } = createRoutingFetch((url) => {
      if (url === '/api/projects') {
        return new Response(
          JSON.stringify({ error: { code: 'membership_check_failed', message: 'Check failed' } }),
          { status: 503, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === '/api/receipts?projectId=7') {
        return Response.json({ receipts: [RECEIPT_FIXTURE], counter: { receiptsInStock: 1, projectsInStock: 1 } });
      }
      return Response.json(MEDIA_TYPES_FIXTURE);
    });
    const client = createApiClient(INIT_DATA, fetchImpl);

    const failure = await fetchProjectScreenData(client, 7).catch((caught: unknown) => caught);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(503);
    expect((failure as ApiError).code).toBe('membership_check_failed');
  });
});