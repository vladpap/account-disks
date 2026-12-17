import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from '../../api/api-client.js';
import type { MediaTypeSummary, ProjectSummary, ReceiptListItem } from '../../api/types.js';
import { fetchAdminReceiptRegistryData } from './receipt-registry-data.js';

/**
 * The admin registry screen data seam (issue #49, spec #20): the
 * screen renders one dense row per card and needs three payloads at
 * once — the card list itself (GET /api/receipts; administrators
 * receive deleted cards too, marked with deletedAt), the project list
 * (GET /api/projects — the search joins project names, the filter
 * offers project options), and the media-types справочник (GET
 * /api/media-types — the rows name the carrier type).
 *
 * These tests pin which endpoints the loader hits, that the session
 * header rides along, and how the payloads combine — through the real
 * client on a recording fake, so no test reaches the network or
 * Telegram (decision #15). The fixtures mirror the server response
 * shapes pinned by the server route files.
 */

const INIT_DATA = 'query_id=test&user=%7B%22id%22%3A1%7D&hash=abc';

const PROJECT_FIXTURE: ProjectSummary[] = [
  { id: 1, name: 'Проект А', receiptsCount: 1, photoPath: null },
];

const MEDIA_TYPE_FIXTURE: MediaTypeSummary[] = [{ id: 1, name: 'диск' }];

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
  deletedAt: '2026-12-10T08:00:00.000Z', // Deleted cards reach administrators.
  authorName: 'Автор',
};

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

describe('fetchAdminReceiptRegistryData', () => {
  it('requests the card list, the projects, and the media types, then combines the payloads', async () => {
    const { fetchImpl, requestedUrls } = createRoutingFetch((url) => {
      if (url === '/api/projects') {
        return Response.json(PROJECT_FIXTURE);
      }
      if (url === '/api/media-types') {
        return Response.json(MEDIA_TYPE_FIXTURE);
      }
      if (url === '/api/receipts') {
        return Response.json({ receipts: [RECEIPT_FIXTURE], counter: { receiptsInStock: 0, projectsInStock: 0 } });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const client = createApiClient(INIT_DATA, fetchImpl);

    const registryData = await fetchAdminReceiptRegistryData(client);

    expect(requestedUrls.sort()).toEqual(['/api/media-types', '/api/projects', '/api/receipts']);
    expect(registryData.projects).toEqual(PROJECT_FIXTURE);
    expect(registryData.mediaTypes).toEqual(MEDIA_TYPE_FIXTURE);
    expect(registryData.receipts).toEqual([RECEIPT_FIXTURE]);
  });

  it('carries the session header on every request', async () => {
    const recordedHeaders: (string | null)[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      recordedHeaders.push(new Headers(init?.headers).get('x-telegram-init-data'));
      if (url === '/api/projects') {
        return Response.json(PROJECT_FIXTURE);
      }
      if (url === '/api/media-types') {
        return Response.json(MEDIA_TYPE_FIXTURE);
      }
      return Response.json({ receipts: [], counter: { receiptsInStock: 0, projectsInStock: 0 } });
    }) as unknown as typeof fetch;
    const client = createApiClient(INIT_DATA, fetchImpl);

    await fetchAdminReceiptRegistryData(client);

    expect(recordedHeaders).toEqual([INIT_DATA, INIT_DATA, INIT_DATA]);
  });

  it('propagates a failed endpoint as an ApiError instead of partial data', async () => {
    const { fetchImpl } = createRoutingFetch((url) => {
      if (url === '/api/receipts') {
        return new Response(
          JSON.stringify({ error: { code: 'forbidden', message: 'Administrator role required' } }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === '/api/projects') {
        return Response.json(PROJECT_FIXTURE);
      }
      return Response.json(MEDIA_TYPE_FIXTURE);
    });
    const client = createApiClient(INIT_DATA, fetchImpl);

    const failure = await fetchAdminReceiptRegistryData(client).catch((caught: unknown) => caught);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(403);
    expect((failure as ApiError).code).toBe('forbidden');
  });
});