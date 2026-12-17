import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/api-client.js';
import { NETWORK_FAILURE_MESSAGE } from '../../api/failure-copy.js';
import { mapSystemStatusFailureToMessage } from './system-status-errors.js';

/**
 * The failure copy of the system-status screen (ticket #57): the screen
 * read can fail — role, session, outage, network — and every failure
 * becomes human Russian copy, never the server's English envelope text.
 * The read has no form-level rule codes of its own, so the record adds
 * the screen's generic wording on top of the shared skeleton's status
 * fallbacks (401/403/503) and its network-failure copy.
 */

describe('mapSystemStatusFailureToMessage', () => {
  it('maps the role failure to the standing access copy', () => {
    const failure = new ApiError(403, 'forbidden', 'Administrator role required');

    expect(mapSystemStatusFailureToMessage(failure)).toBe('Доступ запрещён');
  });

  it('maps an expired session to the reload copy', () => {
    const failure = new ApiError(401, 'unauthenticated', 'Missing member identity');

    expect(mapSystemStatusFailureToMessage(failure)).toBe(
      'Сессия истекла — откройте мини-приложение заново из Telegram',
    );
  });

  it('maps an outage failure to the retry copy', () => {
    const failure = new ApiError(503, 'internal_error', 'Database unavailable');

    expect(mapSystemStatusFailureToMessage(failure)).toBe(
      'Временный сбой — повторите попытку позже',
    );
  });

  it('maps an unmapped server error to the screen generic copy', () => {
    const failure = new ApiError(500, 'internal_error', 'Unexpected failure');

    expect(mapSystemStatusFailureToMessage(failure)).toBe(
      'Не удалось загрузить статус уведомлений — повторите попытку',
    );
  });

  it('maps a network failure to the network copy', () => {
    // A network failure arrives as a TypeError: fetch rejected before any
    // response, so there is no ApiError to read.
    const failure = new TypeError('Failed to fetch');

    expect(mapSystemStatusFailureToMessage(failure)).toBe(NETWORK_FAILURE_MESSAGE);
  });
});