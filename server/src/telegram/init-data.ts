/**
 * Telegram mini app initData validation (issue #34).
 *
 * The mini app sends `Telegram.WebApp.initData` — a query string of fields
 * signed by Telegram — with every request. This module holds the pure
 * verification pieces (issue #18, decision #10, verified against the
 * official documentation recorded on branch research/mini-app-initdata:
 * docs/research/mini-app-initdata.md):
 * - the `data_check_string` built from all fields except `hash`, sorted
 *   alphabetically as `key=value` lines joined with 0x0A;
 * - the secret key: HMAC-SHA-256 of the bot token with the constant string
 *   "WebAppData" used as the HMAC key;
 * - the `hash` field: hex HMAC-SHA-256 of the data_check_string under the
 *   secret key;
 * - the `auth_date` freshness check against an injected clock.
 *
 * The bot token is a secret (issue #18, decision #16): nothing here logs
 * it, and error messages never carry it or the initData itself.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The constant string used as the HMAC key when deriving the secret key
 * from the bot token (issue #18, decision #10; the official Mini Apps
 * documentation calls it the secret key's derivation input).
 */
const WEB_APP_DATA_HMAC_KEY = 'WebAppData';

/** The field carrying the Telegram signature; excluded from the signed data. */
const HASH_FIELD_NAME = 'hash';

/** The field carrying the session timestamp in Unix seconds. */
export const AUTH_DATE_FIELD_NAME = 'auth_date';

/** The field carrying the signed WebAppUser JSON. */
export const USER_FIELD_NAME = 'user';

/**
 * The request header that carries the mini app's initData (issue #34).
 *
 * initData travels in a header and never in the query string: Fastify
 * request logs include req.url, so a secret in the query string would leak
 * into every request log line despite redaction (the warning from the
 * issue #33 smoke test). The application logger redacts this header name
 * as well (src/logging/logger.ts), so the value stays out of the logs too.
 */
export const INIT_DATA_HEADER_NAME = 'x-telegram-init-data';

/**
 * The freshness window for `auth_date`: 24 hours (issue #18 proposes the
 * value; the spec asks for a named configuration constant so the window can
 * be adjusted without redesigning anything). An initData older than this is
 * rejected — a stale session must not act on behalf of the participant.
 */
export const INIT_DATA_MAX_AUTH_DATE_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Parses the initData query string into its fields.
 *
 * initData is a URL-encoded query string (`key=value` pairs joined with
 * "&"); the values are URL-decoded here, which is exactly the form Telegram
 * signed (issue #18, decision #10). Telegram sends each key once; should a
 * request carry a duplicate key, the first occurrence wins and the rest are
 * dropped — a forged duplicate cannot match the signature anyway, so this
 * stays fail closed.
 *
 * @param initData The raw initData string from the request.
 * @returns The decoded fields; an empty string parses to an empty map.
 */
export function parseTelegramInitDataFields(initData: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const [key, value] of new URLSearchParams(initData)) {
    if (!fields.has(key)) {
      fields.set(key, value);
    }
  }
  return fields;
}

/**
 * Builds the `data_check_string` the Telegram hash is computed over.
 *
 * Every field except `hash` becomes a `key=value` line; the entries are
 * sorted alphabetically by key and the lines joined with the 0x0A
 * character (issue #18, decision #10). The `hash` field is excluded
 * because it is the signature itself, not signed data.
 *
 * @param fields The parsed initData fields — `hash` is dropped here.
 *   Values are the URL-decoded field values, exactly what Telegram signed.
 * @returns The data check string, without a trailing newline.
 */
export function buildDataCheckString(fields: ReadonlyMap<string, string>): string {
  return [...fields.entries()]
    .filter(([key]) => key !== HASH_FIELD_NAME)
    .sort(([leftKey], [rightKey]) => (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}

/**
 * Derives the Telegram secret key from the bot token.
 *
 * `secret_key = HMAC-SHA-256(bot_token, "WebAppData")` (issue #18,
 * decision #10): the HMAC key is the constant string "WebAppData" and the
 * signed message is the bot token. The result feeds the `hash`
 * verification of every initData.
 *
 * @param botToken The bot token from @BotFather; a secret (decision #16).
 * @returns The 32-byte secret key.
 */
export function computeTelegramSecretKey(botToken: string): Buffer {
  return createHmac('sha256', WEB_APP_DATA_HMAC_KEY).update(botToken).digest();
}

/**
 * Verifies the `hash` field of parsed initData against the bot token.
 *
 * Recomputes the data_check_string from the fields, derives the secret
 * key, and compares the hex HMAC-SHA-256 under that key with the `hash`
 * field (issue #18, decision #10). The comparison is constant-time, so a
 * forged hash cannot be probed byte by byte through response timing.
 *
 * @param fields The parsed initData fields (URL-decoded values), including
 *   the `hash` field when present.
 * @param botToken The bot token the mini app was launched from; a secret.
 * @returns True only when the `hash` field is present and matches the
 *   recomputed signature exactly.
 */
export function isTelegramInitDataHashValid(
  fields: ReadonlyMap<string, string>,
  botToken: string,
): boolean {
  const receivedHash = fields.get(HASH_FIELD_NAME);
  if (receivedHash === undefined) {
    return false;
  }

  const dataCheckString = buildDataCheckString(fields);
  const secretKey = computeTelegramSecretKey(botToken);
  const expectedHash = createHmac('sha256', secretKey).update(dataCheckString).digest();

  // timingSafeEqual throws on length mismatch, so a wrong-length hash is a
  // plain rejection, not an error: the comparison only runs on equal shapes.
  const receivedHashBytes = Buffer.from(receivedHash, 'hex');
  if (receivedHashBytes.length !== expectedHash.length) {
    return false;
  }
  return timingSafeEqual(receivedHashBytes, expectedHash);
}

/**
 * Checks an `auth_date` against the freshness window (issue #18, decision
 * #10: a stale initData is rejected).
 *
 * The age is `now - auth_date`; the check is fresh when the age does not
 * exceed INIT_DATA_MAX_AUTH_DATE_AGE_MS, so an auth_date exactly at the
 * limit is still accepted and one millisecond over is not. An auth_date in
 * the future (clock skew between the client and this server) has a negative
 * age and passes; it cannot be forged anyway, because the signature covers
 * auth_date itself.
 *
 * @param authDateSeconds The `auth_date` field in Unix seconds.
 * @param now The current instant from the injected clock (issue #33); tests
 *   pin it instead of depending on real time.
 * @returns True when the auth_date is within the freshness window.
 */
export function isTelegramInitDataFresh(authDateSeconds: number, now: Date): boolean {
  const ageInMilliseconds = now.getTime() - authDateSeconds * 1000;
  return ageInMilliseconds <= INIT_DATA_MAX_AUTH_DATE_AGE_MS;
}