/**
 * The production member resolver: identifies the participant behind a
 * request from the Telegram mini app's initData (issue #34) and enforces
 * group-chat membership at the moment of the action (issue #35).
 *
 * Fills the auth seam declared in issue #22 (src/auth/middleware.ts):
 * - reads the initData from the INIT_DATA_HEADER_NAME header (a header, not
 *   the query string: Fastify request logs include req.url, so a query
 *   secret would leak into logs — the warning from the issue #33 smoke
 *   test);
 * - verifies the Telegram signature, HMAC-SHA-256 per issue #18 decision
 *   #10 (src/telegram/init-data.ts);
 * - rejects a stale auth_date against the injected clock (issue #33);
 * - on valid initData, FIRST upserts the participant into the users
 *   directory (telegram_user_id, first_name, username) so every later
 *   action is attributed (decision #10); the administrator flag is NOT
 *   touched here — the admin list belongs to the web interface (decision
 *   #3);
 * - THEN checks chat membership through the injected Telegram client
 *   (issue #35, decision #10): getChatMember for the configured group
 *   chat, run at EVERY action — no membership table and no caching, so
 *   leaving the chat takes effect immediately (user story 12);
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
 * Membership rejections (issue #35): a verified participant who is NOT in
 * the group chat is rejected with 403 "not_a_chat_member" (user story 4),
 * and a membership check that itself fails — network error, Telegram API
 * error, any throw from the client — fails closed with 503
 * "membership_check_failed": a Telegram outage must never open access
 * (user story 13). The 503 is deliberately distinct from the 403: an
 * outage is transient and retryable, while "not a member" is a standing
 * condition.
 *
 * The step order is the one spec #18's Implementation Decisions fix
 * («После успешной проверки: upsert в `users` (`telegram_user_id`,
 * `first_name`, `username`), затем проверка членства через `getChatMember`»):
 * a verified session identifies the participant, so the upsert runs FIRST
 * and the directory entry stands even when the membership check then
 * rejects the action — a rejected non-member and a failed check both leave
 * their users row behind. initData verification precedes BOTH steps: a
 * forged or stale session is rejected before any upsert or membership call.
 */
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import { HttpError } from '../errors.js';
import type { AppDatabase } from '../db/client.js';
import { users } from '../db/schema.js';
import type { Clock } from '../telegram/clock.js';
import type { TelegramClient } from '../telegram/client.js';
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
  /**
   * Telegram client used for the getChatMember membership check (issue
   * #35): production runs the grammY implementation, tests the in-memory
   * fake (decision #15). The check is live — the resolver never caches
   * its answer and keeps no membership table (decision #10).
   */
  telegramClient: TelegramClient;
  /**
   * Structured logger the resolver writes through when a membership check
   * fails (issue #35, decision #16: bot errors are logged). The underlying
   * error travels under the `err` key; Telegram client error messages never
   * carry the bot token (src/telegram/grammy-client.ts), and the logger
   * redacts secrets regardless.
   */
  logger: FastifyBaseLogger;
}

/**
 * Creates the production member resolver (issues #34 and #35).
 *
 * @param dependencies Database, bot token, clock, Telegram client, and
 *   logger injected into the resolver; production builds them from the
 *   Telegram configuration and the opened database (src/index.ts), tests
 *   from the harness.
 * @returns A MemberResolver for the auth middleware: null when no initData
 *   header is present, the member when verification and the membership
 *   check succeed, an HttpError throw when the initData is present but
 *   invalid or stale (401), when the participant is not in the group chat
 *   (403 "not_a_chat_member"), or when the membership check itself fails
 *   (503 "membership_check_failed", fail closed).
 */
export function createTelegramMemberResolver(
  dependencies: TelegramMemberResolverDependencies,
): MemberResolver {
  const { database, botToken, clock, telegramClient, logger } = dependencies;

  return async (request: FastifyRequest): Promise<Member | null> => {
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

    // Spec #18's Implementation Decisions fix the order of the two steps
    // after verification: FIRST the upsert into the users directory, THEN
    // the membership check. The verified session identifies the participant,
    // so the directory entry stands even when the check then rejects the
    // action (see the module docstring).
    upsertParticipant(database, participant, clock.now().toISOString());

    // Issue #35: membership at the moment of the action, checked live
    // through the injected client — no caching, no membership table, so
    // leaving the chat takes effect at the next action (user story 12).
    const isChatMember = await checkGroupChatMembership(telegramClient, logger, participant.telegramUserId);
    if (!isChatMember) {
      throw new HttpError(
        403,
        'not_a_chat_member',
        'Participant is not a member of the Telegram group chat',
      );
    }

    return { telegramUserId: participant.telegramUserId, isAdmin: readIsAdmin(database, participant.telegramUserId) };
  };
}

/**
 * Checks the participant's current group-chat membership (issue #35).
 *
 * The check is live: no result is cached and no membership table exists,
 * so leaving the chat takes effect at the next action (decision #10, user
 * story 12). A check that itself fails fails closed (user story 13): the
 * underlying error is logged (decision #16) and the action is rejected, so
 * a Telegram outage never opens access.
 *
 * @param telegramClient The client performing the getChatMember call.
 * @param logger Where the underlying failure is logged for operators.
 * @param telegramUserId The participant whose membership is checked.
 * @returns True when the participant is currently in the group chat.
 * @throws HttpError 503 "membership_check_failed" when the check itself
 *   fails for any reason — network error, Telegram API error, rate limit,
 *   or an unexpected throw.
 */
async function checkGroupChatMembership(
  telegramClient: TelegramClient,
  logger: FastifyBaseLogger,
  telegramUserId: number,
): Promise<boolean> {
  try {
    return await telegramClient.isUserInGroupChat(telegramUserId);
  } catch (error) {
    // Fail closed on ANY throw from the check, not only on the client's
    // own error types: an outage (or a bug in the client) must reject the
    // action, never pass it through. The error is logged so the outage
    // leaves a trace; the 503 stays distinct from the 403 non-member
    // rejection because an outage is transient and retryable.
    logger.error({ err: error, telegramUserId }, 'Chat membership check failed; the action is rejected');
    throw new HttpError(
      503,
      'membership_check_failed',
      'Chat membership could not be verified; the action is rejected',
    );
  }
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
  // Telegram user ids are integers of up to 52 significant bits (branch
  // research/mini-app-initdata: docs/research/mini-app-initdata.md, §2),
  // safely inside the integer range; a non-integer or non-positive id is
  // not a participant.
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
 * Per spec #18's Implementation Decisions this runs BEFORE the membership
 * check, so a session that verification accepts leaves its directory row
 * even when the membership check then rejects the action.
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