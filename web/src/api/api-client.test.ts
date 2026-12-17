import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from './api-client.js';

/**
 * The API client is the single seam every mini app request goes through
 * (issue #40): it must attach the Telegram initData as the
 * x-telegram-init-data header on EVERY request (the server verifies it
 * per request, server/src/telegram/init-data.ts), parse the success body,
 * and surface failures as the structured error envelope the server sends
 * ({ error: { code, message } }, server/src/error-handler.ts).
 *
 * The fetch function is injected, so these tests run on a recording fake
 * — no real network, no real Telegram (decision #15).
 */

interface RecordedRequest {
  url: string;
  init: RequestInit | undefined;
}

function createRecordingFetch(responseFactory: () => Response): {
  fetchImpl: typeof fetch;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    requests.push({ url: String(url), init });
    // A fresh Response per call: a Response body is single-use, and the
    // client reads it on every request.
    return responseFactory();
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const INIT_DATA = 'query_id=test&user=%7B%22id%22%3A1%7D&hash=abc';

describe('createApiClient', () => {
  it('attaches the initData as the x-telegram-init-data header on every request', async () => {
    const { fetchImpl, requests } = createRecordingFetch(() => jsonResponse(200, { ok: true }));
    const client = createApiClient(INIT_DATA, fetchImpl);

    await client.request('/api/me');
    await client.request('/api/projects');

    expect(requests).toHaveLength(2);
    for (const recorded of requests) {
      const headers = new Headers(recorded.init?.headers);
      expect(headers.get('x-telegram-init-data')).toBe(INIT_DATA);
    }
  });

  it('returns the parsed JSON body for a successful response', async () => {
    const { fetchImpl } = createRecordingFetch(() =>
      jsonResponse(200, { telegramUserId: 42, isAdmin: false }),
    );
    const client = createApiClient(INIT_DATA, fetchImpl);

    const member = await client.request<{ telegramUserId: number; isAdmin: boolean }>('/api/me');

    expect(member).toEqual({ telegramUserId: 42, isAdmin: false });
  });

  it('throws an ApiError carrying the status and code from the error envelope', async () => {
    const { fetchImpl } = createRecordingFetch(() =>
      jsonResponse(403, { error: { code: 'not_a_chat_member', message: 'Not a chat member' } }),
    );
    const client = createApiClient(INIT_DATA, fetchImpl);

    const error = await client.request('/api/me').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.status).toBe(403);
    expect(apiError.code).toBe('not_a_chat_member');
  });

  it('carries the envelope field details on the ApiError (issue #45)', async () => {
    const { fetchImpl } = createRecordingFetch(() =>
      jsonResponse(400, {
        error: {
          code: 'validation_failed',
          message: 'Validation failed',
          details: [
            { path: 'quantity', message: 'Quantity must be at least 1' },
            { path: 'mediaTypeId', message: 'Media type is required' },
          ],
        },
      }),
    );
    const client = createApiClient(INIT_DATA, fetchImpl);

    const error = await client.request('/api/receipts').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('validation_failed');
    expect((error as ApiError).details).toEqual([
      { path: 'quantity', message: 'Quantity must be at least 1' },
      { path: 'mediaTypeId', message: 'Media type is required' },
    ]);
  });

  it('leaves details undefined when the envelope carries none', async () => {
    const { fetchImpl } = createRecordingFetch(() =>
      jsonResponse(400, { error: { code: 'photo_required', message: 'A photo is required' } }),
    );
    const client = createApiClient(INIT_DATA, fetchImpl);

    const error = await client.request('/api/receipts').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).details).toBeUndefined();
  });

  it('falls back to the http_error code when the failure body is not the envelope', async () => {
    const { fetchImpl } = createRecordingFetch(
      () => new Response('<html>gateway error</html>', { status: 502 }),
    );
    const client = createApiClient(INIT_DATA, fetchImpl);

    const error = await client.request('/api/me').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(502);
    expect((error as ApiError).code).toBe('http_error');
  });
});

/**
 * Photo bytes (issue #70, needed by ticket #41 thumbnails) travel
 * through the same session seam: an <img src> cannot carry the
 * x-telegram-init-data header, so the client fetches the bytes itself
 * and the screen renders them from an object URL. requestBlob is that
 * seam — same header contract, same error envelope, binary body.
 */
describe('createApiClient requestBlob', () => {
  it('attaches the initData header and returns the response bytes as a Blob', async () => {
    const photoBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]); // a PNG signature, as bytes
    const { fetchImpl, requests } = createRecordingFetch(
      () => new Response(photoBytes, { status: 200, headers: { 'content-type': 'image/png' } }),
    );
    const client = createApiClient(INIT_DATA, fetchImpl);

    const blob = await client.requestBlob('/api/photos/2026-12/3f2b8c1a.jpg');

    expect(requests).toHaveLength(1);
    const headers = new Headers(requests[0]?.init?.headers);
    expect(headers.get('x-telegram-init-data')).toBe(INIT_DATA);
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('image/png');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(photoBytes);
  });

  it('throws an ApiError carrying the status and code from the error envelope', async () => {
    const { fetchImpl } = createRecordingFetch(() =>
      jsonResponse(404, { error: { code: 'photo_not_found', message: 'No photo is stored' } }),
    );
    const client = createApiClient(INIT_DATA, fetchImpl);

    const error = await client.requestBlob('/api/photos/2026-12/missing.jpg').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.status).toBe(404);
    expect(apiError.code).toBe('photo_not_found');
  });
});