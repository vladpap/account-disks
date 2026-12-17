/**
 * The production member resolver: identifies the participant behind a
 * request from the Telegram mini app's initData (issue #34).
 *
 * Fills the auth seam declared in issue #22 (src/auth/middleware.ts):
 * - reads the initData from the INIT_DATA_HEADER_NAME header (a header, not
 *   the query string: Fastify request logs include req.url, so a query
 *   secret would leak into logs — the warning from the issue #33 smoke
 *   test);
 * - verifies the Telegram signature, HMAC-SHA-256 per issue #18 decision
 *   #10 (src/telegram/init-data.ts);
 * - rejects a stale auth_date against the injected clock (issue #33);
 * - upserts the participant into the users directory (telegram_user_id,
 *   first_name, username) so every later action is attributed (decision
 *   #10); the administrator flag is NOT touched here — the admin list
 *   belongs to the web interface (decision #3);
 * - returns the member with the isAdmin flag read back from the directory:
 *   the client role the CRM needs to hide admin pages (issue #20).
 *
 * Rejection semantics (issue #18 user story 11): a request WITHOUT the
 * header resolves to null — "no authenticated identity" — which public
 * routes ignore and protected routes turn into the standard 401
 * "unauthenticated". A request WITH initData that fails verification is an
 * active rejection: HttpError 401 with a specific code, so a forged or
 * stolen session can never act on behalf of a participant.
 *
 * Chat membership is NOT checked here — that is issue #35.
 */
import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { HttpError } from '../errors.js';
import type { AppDatabase } from '../db/client.js';
import { users } from '../db/schema.js';
import type { Clock } from '../telegram/clock.js';
import {
  AUTH_DATE_FIELD_NAME,
  INIT_DATA_HEADER_NAME,
  USER_FIELD_NAME,
  isTelegramInitDataFresh,
  isTelegramInitDataHashValid,
  parseTelegramInitDataFields,
} from '../telegram/init-data.js';
import type { Member } from './member.js';
import type { MemberResolver } from './middleware.js';

/** The participant fields the initData carries (the users directory row). */
interface InitDataParticipant {
  /** Telegram user id; the stable identity and the users primary key. */
  telegramUserId: number;
  /** Display name from WebAppUser.first_name. */
  firstName: string;
  /** Telegram username, or null when the user has none. */
  username: string | null;
}

/** Everything the resolver needs from its environment. */
export interface TelegramMemberResolverDependencies {
  /** The users directory the participant is upserted into. */
  database: AppDatabase;
  /** The bot token the mini app was launched from; a secret (decision #16). */
  botToken: string;
  /** Source of "now" for the auth_date freshness check (issue #33). */
  clock: Clock;
}

/**
 * Creates the production member resolver (issue #34).
 *
 * @param dependencies Database, bot token, and clock injected into the
 *   resolver; production builds them from the Telegram configuration and
 *   the opened database (src/index.ts), tests from the harness.
 * @returns A MemberResolver for the auth middleware: null when no initData
 *   header is present, the member when verification succeeds, an HttpError
 *   throw when the initData is present but invalid or stale.
 */
export function createTelegramMemberResolver(
  dependencies: TelegramMemberResolverDependencies,
): MemberResolver {
  const { database, botToken, clock } = dependencies;

  return (request: FastifyRequest): Member | null => {
    const headerValue = request.headers[INIT_DATA_HEADER_NAME];
    const initData = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    if (initData === undefined || initData === '') {
      // No credentials sent: anonymous, not rejected. Protected routes
      // answer 401 "unauthenticated" through the requireMember guard.
      return null;
    }

    const fields = parseTelegramInitDataFields(initData);
    if (!isTelegramInitDataHashValid(fields, botToken)) {
      // The signature covers every field, so an invalid hash means the
      // initData did not come from Telegram under this bot's token.
      throw new HttpError(401, 'invalid_init_data', 'Telegram initData signature is not valid');
    }

    const rawAuthDate = fields.get(AUTH_DATE_FIELD_NAME);
    // Number('') is 0 and Number(undefined) is NaN, so an absent or empty
    // value is rejected here rather than passing as a plausible instant.
    const authDateSeconds = rawAuthDate === undefined || rawAuthDate === '' ? Number.NaN : Number(rawAuthDate);
    if (!Number.isInteger(authDateSeconds)) {
      // A validly signed initData always carries auth_date; a missing or
      // malformed value means the field set is not what Telegram signed.
      throw new HttpError(401, 'invalid_init_data', 'Telegram initData has no valid auth_date');
    }
    if (!isTelegramInitDataFresh(authDateSeconds, clock.now())) {
      throw new HttpError(401, 'expired_init_data', 'Telegram initData is older than the freshness window');
    }

    const participant = parseInitDataParticipant(fields.get(USER_FIELD_NAME));
    if (participant === null) {
      throw new HttpError(401, 'invalid_init_data', 'Telegram initData carries no valid user');
    }

    upsertParticipant(database, participant, clock.now().toISOString());
    return { telegramUserId: participant.telegramUserId, isAdmin: readIsAdmin(database, participant.telegramUserId) };
  };
}

/**
 * Reads the participant out of the signed WebAppUser JSON.
 *
 * @param rawUser The raw `user` field value, or undefined when absent.
 * @returns The participant fields, or null when the value is not a JSON
 *   object carrying a positive integer id and a non-empty first name.
 */
function parseInitDataParticipant(rawUser: string | undefined): InitDataParticipant | null {
  if (rawUser === undefined) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawUser);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const candidate = parsed as Record<string, unknown>;
  const { id, first_name: firstName, username } = candidate;
  // Telegram user ids fit in 52 bits (research doc §2), safely inside the
  // integer range; a non-integer or non-positive id is not a participant.
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
    return null;
  }
  if (typeof firstName !== 'string' || firstName === '') {
    return null;
  }
  return {
    telegramUserId: id,
    firstName,
    username: typeof username === 'string' && username !== '' ? username : null,
  };
}

/**
 * Upserts the participant into the users directory (issue #34).
 *
 * A first sighting inserts the row; a later sighting refreshes the display
 * name and username. The administrator flag and created_at are deliberately
 * NOT in the update set: the admin list is owned by the web interface
 * (decision #3), and created_at marks the moment the participant first
 * entered the directory.
 *
 * @param database The users directory to write into.
 * @param participant The verified participant fields.
 * @param createdAtUtc The ISO timestamp for a newly inserted row.
 */
function upsertParticipant(database: AppDatabase, participant: InitDataParticipant, createdAtUtc: string): void {
  database
    .insert(users)
    .values({
      telegramUserId: participant.telegramUserId,
      firstName: participant.firstName,
      username: participant.username,
      isAdmin: false,
      createdAt: createdAtUtc,
    })
    .onConflictDoUpdate({
      target: users.telegramUserId,
      set: { firstName: participant.firstName, username: participant.username },
    })
    .run();
}

/**
 * Reads the administrator flag of a directory row.
 *
 * @param database The users directory.
 * @param telegramUserId The participant whose flag is read.
 * @returns The stored isAdmin flag.
 * @throws Plain Error when the row is missing right after the upsert —
 *   unreachable in practice; a generic failure keeps the role unguessable
 *   behind the 500 contract instead of defaulting to a role.
 */
function readIsAdmin(database: AppDatabase, telegramUserId: number): boolean {
  const storedUser = database
    .select({ isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.telegramUserId, telegramUserId))
    .get();
  if (storedUser === undefined) {
    throw new Error(`Participant ${telegramUserId} is missing from the users table right after the upsert`);
  }
  return storedUser.isAdmin;
}