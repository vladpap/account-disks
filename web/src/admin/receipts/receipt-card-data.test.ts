import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from '../../api/api-client.js';
import type { ChangeLogEntry, MediaTypeSummary, ProjectSummary, ReceiptCardDetail } from '../../api/types.js';
import {
  fetchReceiptCardScreenData,
  parseReceiptIdParam,
} from './receipt-card-data.js';

/**
 * The admin card screen (issue #50, spec #20) needs four endpoints'
 * payloads at once:
 * - GET /api/receipts/:id — the detail answer (card + deletedAt +
 *   author names, the issue #50 extension);
 * - GET /api/receipts/:id/log — the card's change history (the entries
 *   carry authorName since issue #53);
 * - GET /api/media-types and GET /api/projects — the справочники the
 *   fields join with and the «было → стало» lines resolve ids through.
 *
 * fetchReceiptCardScreenData is that composition, with the one
 * distinction the screen needs: a 404 from the card read is a
 * legitimate «карточка не найдена» state, not a load failure — every
 * other failure propagates for the error banner with a retry. These
 * tests pin which endpoints the loader hits, the not-found contract,
 * and the failure propagation — through the real client on a recording
 * fake, so no test reaches the network or Telegram (decision #15).
 */

const INIT_DATA = 'query_id=test&user=%7B%22id%22%3A1%7D&hash=abc';

const CARD_FIXTURE: ReceiptCardDetail = {
  id: 5,
  kind: 'intake',
  mediaTypeId: 1,
  quantity: 3,
  projectId: 7,
  naming: 'именование заказчика',
  intakeDate: '2026-12-01',
  intakeAuthorId: 47110001,
  intakeNote: 'заметка поступления',
  handoverDate: null,
  handoverAuthorId: null,
  handoverNote: null,
  photoPath: 'photos/2026-12/fixture.jpg',
  createdAt: '2026-12-01T10:00:00.000Z',
  deletedAt: null,
  intakeAuthorName: 'Тест Участник',
  handoverAuthorName: null,
};

const HISTORY_FIXTURE: ChangeLogEntry[] = [
  {
    id: 2,
    receiptId: 5,
    timestamp: '2026-12-02T08:00:00.000Z',
    authorId: 47110002,
    authorName: 'Нина (@nina)',
    action: 'edited',
    field: 'quantity',
    oldValue: '3',
    newValue: '5',
  },
  {
    id: 1,
    receiptId: 5,
    timestamp: '2026-12-01T10:00:00.000Z',
    authorId: 47110001,
    authorName: 'Тест Участник',
    action: 'created',
    field: null,
    oldValue: null,
    newValue: null,
  },
];

const MEDIA_TYPES_FIXTURE: MediaTypeSummary[] = [{ id: 1, name: 'диск' }];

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

describe('parseReceiptIdParam', () => {
  it('accepts a positive integer id', () => {
    expect(parseReceiptIdParam('12')).toBe(12);
  });

  it('rejects anything that is not a positive integer', () => {
    expect(parseReceiptIdParam(undefined)).toBeNull();
    expect(parseReceiptIdParam('')).toBeNull();
    expect(parseReceiptIdParam('abc')).toBeNull();
    expect(parseReceiptIdParam('0')).toBeNull();
    expect(parseReceiptIdParam('-3')).toBeNull();
    expect(parseReceiptIdParam('1.5')).toBeNull();
  });
});

describe('fetchReceiptCardScreenData', () => {
  it('requests the card, its history, and both справочника, then combines the payloads', async () => {
    const { fetchImpl, requestedUrls } = createRoutingFetch((url) => {
      if (url === '/api/receipts/5') {
        return Response.json(CARD_FIXTURE);
      }
      if (url === '/api/receipts/5/log') {
        return Response.json(HISTORY_FIXTURE);
      }
      if (url === '/api/media-types') {
        return Response.json(MEDIA_TYPES_FIXTURE);
      }
      if (url === '/api/projects') {
        return Response.json(PROJECTS_FIXTURE);
      }
      return Response.json({ error: { code: 'not_found', message: 'unexpected url' } }, { status: 404 });
    });
    const apiClient = createApiClient(INIT_DATA, fetchImpl);

    const screenData = await fetchReceiptCardScreenData(apiClient, 5);

    expect(screenData.kind).toBe('found');
    if (screenData.kind !== 'found') {
      throw new Error('Expected the found state');
    }
    expect(screenData.card).toEqual(CARD_FIXTURE);
    expect(screenData.history).toEqual(HISTORY_FIXTURE);
    expect(screenData.referenceNames.mediaTypeNameById.get(1)).toBe('диск');
    expect(screenData.referenceNames.projectNameById.get(7)).toBe('Проект А');
    // Every endpoint of the screen was requested.
    expect(requestedUrls).toEqual(
      expect.arrayContaining([
        '/api/receipts/5',
        '/api/receipts/5/log',
        '/api/media-types',
        '/api/projects',
      ]),
    );
  });

  it('answers not_found when the card read is a 404, without fetching the rest', async () => {
    const { fetchImpl, requestedUrls } = createRoutingFetch((url) => {
      if (url === '/api/receipts/5') {
        return Response.json(
          { error: { code: 'receipt_not_found', message: 'Receipt 5 does not exist' } },
          { status: 404 },
        );
      }
      return Response.json({ error: { code: 'unexpected', message: 'should not be reached' } }, { status: 500 });
    });
    const apiClient = createApiClient(INIT_DATA, fetchImpl);

    const screenData = await fetchReceiptCardScreenData(apiClient, 5);

    expect(screenData).toEqual({ kind: 'not_found' });
    // The card read failed first: no further request goes out.
    expect(requestedUrls).toEqual(['/api/receipts/5']);
  });

  it('propagates a non-404 failure of the card read for the error banner', async () => {
    const { fetchImpl } = createRoutingFetch(() =>
      Response.json({ error: { code: 'internal_error', message: 'boom' } }, { status: 500 }),
    );
    const apiClient = createApiClient(INIT_DATA, fetchImpl);

    await expect(fetchReceiptCardScreenData(apiClient, 5)).rejects.toThrow(ApiError);
  });

  it('propagates a failure of the history or the справочники', async () => {
    const { fetchImpl } = createRoutingFetch((url) => {
      if (url === '/api/receipts/5') {
        return Response.json(CARD_FIXTURE);
      }
      return Response.json({ error: { code: 'internal_error', message: 'boom' } }, { status: 500 });
    });
    const apiClient = createApiClient(INIT_DATA, fetchImpl);

    await expect(fetchReceiptCardScreenData(apiClient, 5)).rejects.toThrow(ApiError);
  });
});