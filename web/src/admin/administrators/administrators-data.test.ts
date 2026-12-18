import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from '../../api/api-client.js';
import type { AdministratorSummary } from '../../api/types.js';
import { fetchAdministrators } from './administrators-data.js';

/**
 * Ticket #55 (spec #20): the administrators screen loads its list from
 * GET /api/admins (the finished server endpoint of issue #31). This
 * thin loader is the screen's single data seam; the tests pin which
 * endpoint it hits, that the session header rides along, and that a
 * failed answer surfaces as an ApiError — through the real client on a
 * recording fake, so no test reaches the network or Telegram
 * (decision #15).
 *
 * The fixture mirrors the server response shape pinned by
 * server/src/domain/administrators.ts (AdministratorSummary).
 */

const INIT_DATA = 'query_id=test&user=%7B%22id%22%3A1%7D&hash=abc';

const ADMINISTRATORS_FIXTURE: AdministratorSummary[] = [
  { telegramUserId: 47110001, firstName: 'Ника', isAdmin: true },
  { telegramUserId: 47110002, firstName: 'Пётр', isAdmin: true },
];

describe('fetchAdministrators', () => {
  it('requests the administrator list and returns its payload', async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      requestedUrls.push(String(url));
      return Response.json(ADMINISTRATORS_FIXTURE);
    }) as unknown as typeof fetch;
    const client = createApiClient(INIT_DATA, fetchImpl);

    const administrators = await fetchAdministrators(client);

    expect(requestedUrls).toEqual(['/api/admins']);
    expect(administrators).toEqual(ADMINISTRATORS_FIXTURE);
  });

  it('carries the session header on the request', async () => {
    const recordedHeaders: (string | null)[] = [];
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      recordedHeaders.push(new Headers(init?.headers).get('x-telegram-init-data'));
      return Response.json([]);
    }) as unknown as typeof fetch;
    const client = createApiClient(INIT_DATA, fetchImpl);

    await fetchAdministrators(client);

    expect(recordedHeaders).toEqual([INIT_DATA]);
  });

  it('propagates a failed list request as an ApiError', async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({ error: { code: 'forbidden', message: 'Administrator role required' } }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;
    const client = createApiClient(INIT_DATA, fetchImpl);

    const failure = await fetchAdministrators(client).catch((caught: unknown) => caught);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(403);
    expect((failure as ApiError).code).toBe('forbidden');
  });
});