import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from './api-client.js';
import { fetchMainScreenData } from './main-screen-data.js';
import type { ProjectSummary, ReceiptListItem } from './types.js';

/**
 * The main screen needs three pieces of data from two endpoints
 * (ticket #41): the project list (GET /api/projects — name, receipt
 * count, thumbnail path) and the card list with its whole-registry
 * «в наличии» counter (GET /api/receipts — the counter drives the
 * pinned summary line, the cards drive the client-side segment
 * derivation). fetchMainScreenData is that composition; these tests
 * pin which endpoints it hits, that the session header rides along,
 * and how the payloads are combined — through the real client on a
 * recording fake, so no test reaches the network or Telegram
 * (decision #15).
 *
 * The fixtures mirror the server response shapes pinned by
 * server/src/routes/projects.ts and server/src/routes/receipts.ts.
 */

const INIT_DATA = 'query_id=test&user=%7B%22id%22%3A1%7D&hash=abc';

const PROJECT_FIXTURE: ProjectSummary[] = [
  { id: 1, name: 'Проект А', receiptsCount: 3, photoPath: 'photos/2026-12/3f2b8c1a.jpg' },
  { id: 2, name: 'Проект Б', receiptsCount: 0, photoPath: null },
];

const RECEIPT_FIXTURE: ReceiptListItem = {
  id: 10,
  kind: 'intake',
  mediaTypeId: 1,
  quantity: 2,
  projectId: 1,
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
  authorName: 'Автор Поступлений (@author)',
};

const COUNTER_FIXTURE = { receiptsInStock: 2, projectsInStock: 1 };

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

describe('fetchMainScreenData', () => {
  it('requests the project list and the card list, then combines their payloads', async () => {
    const { fetchImpl, requestedUrls } = createRoutingFetch((url) => {
      if (url === '/api/projects') {
        return Response.json(PROJECT_FIXTURE);
      }
      if (url === '/api/receipts') {
        return Response.json({ receipts: [RECEIPT_FIXTURE], counter: COUNTER_FIXTURE });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const client = createApiClient(INIT_DATA, fetchImpl);

    const mainScreenData = await fetchMainScreenData(client);

    expect(requestedUrls.sort()).toEqual(['/api/projects', '/api/receipts']);
    expect(mainScreenData.projects).toEqual(PROJECT_FIXTURE);
    expect(mainScreenData.receipts).toEqual([RECEIPT_FIXTURE]);
    expect(mainScreenData.counter).toEqual(COUNTER_FIXTURE);
  });

  it('carries the session header on both requests', async () => {
    const recordedHeaders: (string | null)[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      recordedHeaders.push(new Headers(init?.headers).get('x-telegram-init-data'));
      if (url === '/api/projects') {
        return Response.json(PROJECT_FIXTURE);
      }
      return Response.json({ receipts: [], counter: COUNTER_FIXTURE });
    }) as unknown as typeof fetch;
    const client = createApiClient(INIT_DATA, fetchImpl);

    await fetchMainScreenData(client);

    expect(recordedHeaders).toEqual([INIT_DATA, INIT_DATA]);
  });

  it('propagates a failed endpoint as an ApiError instead of partial data', async () => {
    const { fetchImpl } = createRoutingFetch((url) => {
      if (url === '/api/projects') {
        return new Response(
          JSON.stringify({ error: { code: 'membership_check_failed', message: 'Check failed' } }),
          { status: 503, headers: { 'content-type': 'application/json' } },
        );
      }
      return Response.json({ receipts: [RECEIPT_FIXTURE], counter: COUNTER_FIXTURE });
    });
    const client = createApiClient(INIT_DATA, fetchImpl);

    const failure = await fetchMainScreenData(client).catch((caught: unknown) => caught);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(503);
    expect((failure as ApiError).code).toBe('membership_check_failed');
  });
});