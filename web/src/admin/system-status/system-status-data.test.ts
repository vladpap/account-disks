import { describe, expect, it } from 'vitest';
import { createApiClient } from '../../api/api-client.js';
import { NETWORK_FAILURE_MESSAGE } from '../../api/failure-copy.js';
import type { SystemStatusNotification } from '../../api/types.js';
import {
  loadSystemStatusScreenData,
  SYSTEM_STATUS_NOTIFICATIONS_PATH,
} from './system-status-data.js';

/**
 * The data load of the system-status screen (ticket #57): one endpoint,
 * GET /api/system-status/notifications. The loader maps every failure
 * to human Russian copy inside its payload (the screen's useScreenData
 * has no per-failure message channel), so these tests pin the endpoint
 * it hits, the session header, and both payload shapes — through the
 * real client on a recording fake, so no test reaches the network or
 * Telegram (decision #15).
 */

const INIT_DATA = 'query_id=test&user=%7B%22id%22%3A1%7D&hash=abc';

/** One fixture notification, mirroring the server response shape. */
const NOTIFICATION_FIXTURE: SystemStatusNotification = {
  id: 7,
  event: 'handed_over',
  status: 'failed',
  attempts: 3,
  receiptId: 42,
  projectName: 'Альфа',
  mediaTypeName: 'диск',
  createdAt: '2026-12-17T10:00:00.000Z',
  sentAt: null,
};

/** Routes the request to a canned answer and records what was sent. */
function createRoutingFetch(responseForRequest: (url: string) => Response): {
  fetchImpl: typeof fetch;
  requestedUrls: string[];
} {
  const requestedUrls: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    requestedUrls.push(String(url));
    // A fresh Response per call: a Response body is single-use.
    return responseForRequest(String(url));
  }) as unknown as typeof fetch;
  return { fetchImpl, requestedUrls };
}

describe('loadSystemStatusScreenData', () => {
  it('requests the notifications endpoint and returns the ready payload', async () => {
    const { fetchImpl, requestedUrls } = createRoutingFetch(() =>
      Response.json([NOTIFICATION_FIXTURE]),
    );
    const client = createApiClient(INIT_DATA, fetchImpl);

    const screenData = await loadSystemStatusScreenData(client);

    expect(requestedUrls).toEqual([SYSTEM_STATUS_NOTIFICATIONS_PATH]);
    expect(screenData).toEqual({ kind: 'ready', notifications: [NOTIFICATION_FIXTURE] });
  });

  it('carries the session header on the request', async () => {
    const recordedHeaders: (string | null)[] = [];
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      recordedHeaders.push(new Headers(init?.headers).get('x-telegram-init-data'));
      return Response.json([]);
    }) as unknown as typeof fetch;
    const client = createApiClient(INIT_DATA, fetchImpl);

    await loadSystemStatusScreenData(client);

    expect(recordedHeaders).toEqual([INIT_DATA]);
  });

  it('maps a role failure to the failure payload with human copy', async () => {
    const { fetchImpl } = createRoutingFetch(() =>
      new Response(
        JSON.stringify({ error: { code: 'forbidden', message: 'Administrator role required' } }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      ),
    );
    const client = createApiClient(INIT_DATA, fetchImpl);

    const screenData = await loadSystemStatusScreenData(client);

    expect(screenData).toEqual({ kind: 'failed', message: 'Доступ запрещён' });
  });

  it('maps a network failure to the failure payload with the network copy', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const client = createApiClient(INIT_DATA, fetchImpl);

    const screenData = await loadSystemStatusScreenData(client);

    expect(screenData).toEqual({ kind: 'failed', message: NETWORK_FAILURE_MESSAGE });
  });
});