/**
 * Unit tests for the pure initData validation functions (issue #34).
 *
 * The agreed seam for these functions is direct unit testing (issue #18,
 * Testing Decisions: "unit tests only for pure functions: building
 * data_check_string and HMAC-SHA-256 verification, the auth_date freshness
 * boundary"). The expected values come from an independent source of truth:
 * the algorithm verified against the official Telegram documentation
 * recorded on branch research/mini-app-initdata:
 * docs/research/mini-app-initdata.md, with the known-answer vector computed
 * outside the application (Python hmac/hashlib), so the tests pin the
 * key/message order and the encoding instead of recomputing them the way
 * the implementation does.
 */
import { describe, expect, it } from 'vitest';
import {
  buildDataCheckString,
  computeTelegramSecretKey,
  INIT_DATA_MAX_AUTH_DATE_AGE_MS,
  isTelegramInitDataFresh,
  isTelegramInitDataHashValid,
  parseTelegramInitDataFields,
} from '../src/telegram/init-data.js';

/**
 * The field set of the known-answer vector (issue #10, branch
 * research/mini-app-initdata: docs/research/mini-app-initdata.md, §3):
 * the official example layout with auth_date, query_id, and user fields.
 */
const KNOWN_ANSWER_FIELDS: ReadonlyMap<string, string> = new Map([
  ['auth_date', '1765980000'],
  ['query_id', 'AAHdFAoDAAAAAAAAAAQBEg'],
  ['user', '{"id":47110001,"first_name":"Nika","username":"nika_tester","language_code":"ru"}'],
]);

/**
 * The bot token of the known-answer vector. Clearly fake; the expected
 * secret key and hash below were computed independently (Python
 * hmac/hashlib), so they pin the HMAC key/message order: the HMAC key is
 * the constant "WebAppData" and the signed message is the token.
 */
const KNOWN_ANSWER_BOT_TOKEN = '7777777777:AATestTelegramBotTokenDoNotUseInProd';

/** The secret key of the known-answer vector, hex, computed in Python. */
const KNOWN_ANSWER_SECRET_KEY_HEX = '585a4d3bb90ef8c5910199306669905d1506ded03ee654cfefdf7a4b80449ea5';

/** The initData hash of the known-answer vector, hex, computed in Python. */
const KNOWN_ANSWER_HASH = 'ca30f765af4625b77580696a9763a776ac961596437eb97e4078b4369b89606e';

describe('computeTelegramSecretKey (issue #34)', () => {
  it('derives the secret key as HMAC-SHA-256 of the token under "WebAppData"', () => {
    const secretKey = computeTelegramSecretKey(KNOWN_ANSWER_BOT_TOKEN);

    expect(secretKey.toString('hex')).toBe(KNOWN_ANSWER_SECRET_KEY_HEX);
  });
});

describe('isTelegramInitDataHashValid (issue #34)', () => {
  it('accepts the initData whose hash matches the known-answer vector', () => {
    const fields = new Map(KNOWN_ANSWER_FIELDS);
    fields.set('hash', KNOWN_ANSWER_HASH);

    expect(isTelegramInitDataHashValid(fields, KNOWN_ANSWER_BOT_TOKEN)).toBe(true);
  });

  it('rejects initData whose hash was computed under a different bot token', () => {
    const fields = new Map(KNOWN_ANSWER_FIELDS);
    fields.set('hash', KNOWN_ANSWER_HASH);

    expect(isTelegramInitDataHashValid(fields, '9999999999:ADifferentBotTokenThatMustNotVerify')).toBe(false);
  });

  it('rejects initData whose signed fields were tampered with after signing', () => {
    const fields = new Map(KNOWN_ANSWER_FIELDS);
    fields.set('hash', KNOWN_ANSWER_HASH);
    fields.set('auth_date', '1765999999');

    expect(isTelegramInitDataHashValid(fields, KNOWN_ANSWER_BOT_TOKEN)).toBe(false);
  });

  it('rejects initData without a hash field', () => {
    expect(isTelegramInitDataHashValid(KNOWN_ANSWER_FIELDS, KNOWN_ANSWER_BOT_TOKEN)).toBe(false);
  });

  it('verifies a fully URL-encoded initData string end to end', () => {
    // The whole initData as Telegram would send it, URL-encoded, produced
    // independently in Python. Parsing must decode the fields back to the
    // exact signed form before the hash check.
    const encodedInitData =
      'auth_date=1765980000&query_id=AAHdFAoDAAAAAAAAAAQBEg' +
      '&user=%7B%22id%22%3A47110001%2C%22first_name%22%3A%22Nika%22%2C%22username%22%3A%22nika_tester%22%2C%22language_code%22%3A%22ru%22%7D' +
      '&hash=ca30f765af4625b77580696a9763a776ac961596437eb97e4078b4369b89606e';

    const fields = parseTelegramInitDataFields(encodedInitData);

    expect(isTelegramInitDataHashValid(fields, KNOWN_ANSWER_BOT_TOKEN)).toBe(true);
  });
});

describe('parseTelegramInitDataFields (issue #34)', () => {
  it('parses the query string into decoded field values', () => {
    const initData =
      'auth_date=1765980000&query_id=AAHdFAoDAAAAAAAAAAQBEg' +
      '&user=%7B%22id%22%3A47110001%2C%22first_name%22%3A%22Nika%22%7D&hash=abc123';

    const fields = parseTelegramInitDataFields(initData);

    expect(fields.get('auth_date')).toBe('1765980000');
    expect(fields.get('query_id')).toBe('AAHdFAoDAAAAAAAAAAQBEg');
    expect(fields.get('user')).toBe('{"id":47110001,"first_name":"Nika"}');
    expect(fields.get('hash')).toBe('abc123');
  });

  it('parses an empty string into an empty field map', () => {
    expect(parseTelegramInitDataFields('')).toEqual(new Map());
  });
});

/**
 * A fixed instant so the freshness boundary tests never depend on real
 * time (issue #18, Testing Decisions: clocks are injected).
 */
const FIXED_NOW = new Date('2026-12-17T12:00:00.000Z');

/** The auth_date (in seconds) whose age is exactly the freshness window. */
const EXACTLY_AT_LIMIT_AUTH_DATE_SECONDS =
  (FIXED_NOW.getTime() - INIT_DATA_MAX_AUTH_DATE_AGE_MS) / 1000;

describe('auth_date freshness boundary (issue #34)', () => {
  it('names the freshness window as 24 hours in milliseconds', () => {
    // The spec proposes 24 hours (issue #18); pinning the value stops a
    // silent widening or narrowing of the session window.
    expect(INIT_DATA_MAX_AUTH_DATE_AGE_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('accepts an auth_date exactly at the limit (inclusive boundary)', () => {
    expect(isTelegramInitDataFresh(EXACTLY_AT_LIMIT_AUTH_DATE_SECONDS, FIXED_NOW)).toBe(true);
  });

  it('rejects an auth_date just over the limit', () => {
    // auth_date is whole seconds, so one second past the window is the
    // smallest reachable "just over" instant.
    const justOverLimit = EXACTLY_AT_LIMIT_AUTH_DATE_SECONDS - 1;

    expect(isTelegramInitDataFresh(justOverLimit, FIXED_NOW)).toBe(false);
  });

  it('accepts a recent auth_date', () => {
    const recentAuthDateSeconds = Math.floor(FIXED_NOW.getTime() / 1000) - 60;

    expect(isTelegramInitDataFresh(recentAuthDateSeconds, FIXED_NOW)).toBe(true);
  });
});

describe('buildDataCheckString (issue #34)', () => {
  it('joins fields as key=value lines sorted alphabetically, joined with 0x0A', () => {
    const dataCheckString = buildDataCheckString(KNOWN_ANSWER_FIELDS);

    expect(dataCheckString).toBe(
      'auth_date=1765980000\n' +
        'query_id=AAHdFAoDAAAAAAAAAAQBEg\n' +
        'user={"id":47110001,"first_name":"Nika","username":"nika_tester","language_code":"ru"}',
    );
  });

  it('excludes the hash field, which is the signature itself and not signed data', () => {
    const fieldsWithHash = new Map(KNOWN_ANSWER_FIELDS);
    fieldsWithHash.set('hash', 'ca30f765af4625b77580696a9763a776ac961596437eb97e4078b4369b89606e');

    expect(buildDataCheckString(fieldsWithHash)).toBe(buildDataCheckString(KNOWN_ANSWER_FIELDS));
  });

  it('sorts fields alphabetically regardless of insertion order', () => {
    const reversed = new Map<string, string>([
      ['user', 'u'],
      ['query_id', 'q'],
      ['auth_date', 'a'],
    ]);

    expect(buildDataCheckString(reversed)).toBe('auth_date=a\nquery_id=q\nuser=u');
  });
});