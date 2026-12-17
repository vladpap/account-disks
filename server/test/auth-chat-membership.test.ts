/**
 * Integration tests for chat-membership enforcement (issue #35).
 *
 * The agreed seam (issue #18, Testing Decisions): "the application with a
 * substituted Telegram client and injected clocks", driven through the HTTP
 * API. These tests run the REAL member resolver (createTelegramMemberResolver)
 * over the harness's fake Telegram client, so the whole path — initData
 * verification, the getChatMember membership check, and the users upsert —
 * runs exactly as it does in production (decision #15: no real Telegram).
 *
 * What issue #35 adds on top of the #34 identification path (decision #10,
 * user stories 4, 12, 13), in the step order spec #18's Implementation
 * Decisions fix — on valid initData FIRST the users upsert, THEN the
 * membership check:
 * - a chat member passes and acts on protected routes;
 * - a non-member is rejected with a structured 403, but its directory row
 *   stands — the entry is created on successful initData identification;
 * - a membership check that itself fails fails closed, and its directory
 *   row stands the same way;
 * - membership is re-checked at every action: no caching, no membership
 *   table, so leaving the chat takes effect immediately;
 * - invalid initData is rejected before the upsert and before any
 *   membership call.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createTelegramMemberResolver } from '../src/auth/telegram-member-resolver.js';
import type { AppDatabase } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { createAppLogger } from '../src/logging/logger.js';
import { TelegramClientError } from '../src/telegram/client.js';
import { INIT_DATA_HEADER_NAME } from '../src/telegram/init-data.js';
import { CollectingStream } from './support/collecting-stream.js';
import { buildTestInitData, TEST_BOT_TOKEN } from './support/init-data-fixture.js';
import { withHarness, type HarnessResolverContext } from './support/harness.js';

/**
 * A fixed instant so auth_date freshness never depends on real time (issue
 * #18, Testing Decisions: clocks are injected).
 */
const FIXED_NOW = new Date('2026-12-17T12:00:00.000Z');
const FIXED_NOW_SECONDS = Math.floor(FIXED_NOW.getTime() / 1000);

/** An auth_date 60 seconds before the fixed now: well inside the window. */
const FRESH_AUTH_DATE_SECONDS = FIXED_NOW_SECONDS - 60;

/** An auth_date 25 hours before the fixed now: outside the 24-hour window. */
const STALE_AUTH_DATE_SECONDS = FIXED_NOW_SECONDS - 25 * 60 * 60;

/** A participant id used by the tests; absent from every fresh database. */
const PARTICIPANT_TELEGRAM_ID = 47110090;

/**
 * The harness options that run the REAL resolver with the membership check
 * (issue #35): a fixed clock, and the production resolver over the harness
 * database, the test bot token, and the harness fake Telegram client.
 */
const MEMBERSHIP_RESOLVER_OPTIONS = {
  clock: { now: () => FIXED_NOW },
  memberResolver: (context: HarnessResolverContext) =>
    createTelegramMemberResolver({
      database: context.database,
      botToken: TEST_BOT_TOKEN,
      clock: context.clock,
      telegramClient: context.telegramClient,
      logger: context.logger,
    }),
};

/** Builds a fresh initData for the test participant (signed, not stale). */
function buildFreshInitData(): string {
  return buildTestInitData({
    user: { telegramUserId: PARTICIPANT_TELEGRAM_ID, firstName: 'Nika', username: 'nika_tester' },
    authDateSeconds: FRESH_AUTH_DATE_SECONDS,
  });
}

/** Reads the test participant's directory row, or undefined when absent. */
function readStoredParticipant(database: AppDatabase): typeof users.$inferSelect | undefined {
  return database
    .select()
    .from(users)
    .where(eq(users.telegramUserId, PARTICIPANT_TELEGRAM_ID))
    .get();
}

describe('chat membership enforcement (issue #35)', () => {
  it('lets a chat member pass and act on protected routes', async () => {
    await withHarness(async (harness) => {
      const initData = buildFreshInitData();

      const meResponse = await harness.app.inject({
        method: 'GET',
        url: '/api/me',
        headers: { [INIT_DATA_HEADER_NAME]: initData },
      });

      expect(meResponse.statusCode).toBe(200);
      expect(meResponse.json()).toEqual({ telegramUserId: PARTICIPANT_TELEGRAM_ID, isAdmin: false });

      // The membership check actually ran, for this participant.
      expect(harness.telegramClient.membershipChecks).toEqual([PARTICIPANT_TELEGRAM_ID]);

      // The gate is uniform: another protected route behaves the same way.
      const mediaTypesResponse = await harness.app.inject({
        method: 'GET',
        url: '/api/media-types',
        headers: { [INIT_DATA_HEADER_NAME]: initData },
      });

      expect(mediaTypesResponse.statusCode).toBe(200);
      expect(harness.telegramClient.membershipChecks).toEqual([
        PARTICIPANT_TELEGRAM_ID,
        PARTICIPANT_TELEGRAM_ID,
      ]);

      // The member is in the directory on the first successful action
      // (user story 5), attributed by Telegram id.
      const storedUser = harness.database
        .select()
        .from(users)
        .where(eq(users.telegramUserId, PARTICIPANT_TELEGRAM_ID))
        .get();
      expect(storedUser).toMatchObject({
        telegramUserId: PARTICIPANT_TELEGRAM_ID,
        firstName: 'Nika',
        username: 'nika_tester',
      });
    }, MEMBERSHIP_RESOLVER_OPTIONS);
  });

  it('rejects a non-member with a structured 403 but keeps the directory row (spec #18 order)', async () => {
    await withHarness(async (harness) => {
      // The participant's session is valid, but they are not in the chat.
      harness.telegramClient.setMembershipResult(false);
      const initData = buildFreshInitData();

      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/me',
        headers: { [INIT_DATA_HEADER_NAME]: initData },
      });

      expect(response.statusCode).toBe(403);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('not_a_chat_member');

      // The check ran and produced the rejection.
      expect(harness.telegramClient.membershipChecks).toEqual([PARTICIPANT_TELEGRAM_ID]);

      // Spec #18's order: the upsert runs before the membership check, so
      // the directory entry stands even though the action is rejected — a
      // verified session identifies the participant, and the entry is
      // created on successful initData identification.
      const storedUser = harness.database
        .select()
        .from(users)
        .where(eq(users.telegramUserId, PARTICIPANT_TELEGRAM_ID))
        .get();
      expect(storedUser).toMatchObject({
        telegramUserId: PARTICIPANT_TELEGRAM_ID,
        firstName: 'Nika',
        username: 'nika_tester',
      });
    }, MEMBERSHIP_RESOLVER_OPTIONS);
  });

  it('fails closed with a structured 503 on a network error, and the directory row stands', async () => {
    await withHarness(async (harness) => {
      // The check itself throws — a Telegram outage, never a "member"
      // answer. Fail closed must reject the action, not open access.
      harness.telegramClient.failNextMembershipCheck(
        new TelegramClientError('Telegram API request failed: network error'),
      );
      const initData = buildFreshInitData();

      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/me',
        headers: { [INIT_DATA_HEADER_NAME]: initData },
      });

      expect(response.statusCode).toBe(503);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('membership_check_failed');

      // The check was attempted (recorded) even though it failed.
      expect(harness.telegramClient.membershipChecks).toEqual([PARTICIPANT_TELEGRAM_ID]);

      // The action is still rejected, but the directory row stands: the
      // upsert ran before the check (spec #18 order), so a failed check
      // leaves the participant in the users directory.
      expect(readStoredParticipant(harness.database)).toMatchObject({
        telegramUserId: PARTICIPANT_TELEGRAM_ID,
      });
    }, MEMBERSHIP_RESOLVER_OPTIONS);
  });

  it('fails closed on any throw from the check, not only the client error type', async () => {
    await withHarness(async (harness) => {
      // A plain Error stands in for any unexpected failure (a bug in the
      // client, a cancelled request): the action is still rejected, so a
      // non-client throw can never slip the request through.
      harness.telegramClient.failNextMembershipCheck(new Error('unexpected client bug'));
      const initData = buildFreshInitData();

      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/me',
        headers: { [INIT_DATA_HEADER_NAME]: initData },
      });

      expect(response.statusCode).toBe(503);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('membership_check_failed');
      // The directory row stands the same way as above: the upsert ran
      // before the check (spec #18 order).
      expect(readStoredParticipant(harness.database)).toMatchObject({
        telegramUserId: PARTICIPANT_TELEGRAM_ID,
      });
    }, MEMBERSHIP_RESOLVER_OPTIONS);
  });

  it('logs the failed membership check so an outage leaves a trace, without leaking secrets', async () => {
    // A fail-closed rejection is silent to the client beyond the 503, so
    // the operator-visible trace is the log line (decision #16: bot errors
    // are logged). The line must name the failed participant and carry the
    // underlying error, but never the bot token or the initData.
    const stream = new CollectingStream();
    const logger = createAppLogger({ destination: stream, level: 'info' });

    await withHarness(
      async (harness) => {
        harness.telegramClient.failNextMembershipCheck(
          new TelegramClientError('Telegram API request failed: network error'),
        );
        const initData = buildFreshInitData();
        await harness.app.inject({
          method: 'GET',
          url: '/api/me',
          headers: { [INIT_DATA_HEADER_NAME]: initData },
        });
      },
      { ...MEMBERSHIP_RESOLVER_OPTIONS, logger },
    );

    const logText = stream.allText();
    // Sanity: the failed check is actually reported, for the right user.
    expect(logText).toContain('Chat membership check failed');
    expect(logText).toContain(String(PARTICIPANT_TELEGRAM_ID));
    // The secrets never reach the line.
    expect(logText).not.toContain(TEST_BOT_TOKEN);
    expect(logText).not.toContain('auth_date=');
    expect(logText).not.toContain('hash=');
  });

  it('checks membership at every action: no caching, no membership table', async () => {
    await withHarness(async (harness) => {
      const initData = buildFreshInitData();

      // First action: the participant is in the chat, so it passes.
      const firstResponse = await harness.app.inject({
        method: 'GET',
        url: '/api/me',
        headers: { [INIT_DATA_HEADER_NAME]: initData },
      });
      expect(firstResponse.statusCode).toBe(200);
      expect(harness.telegramClient.membershipChecks).toEqual([PARTICIPANT_TELEGRAM_ID]);

      // The participant leaves the chat: the live answer flips to false.
      harness.telegramClient.setMembershipResult(false);

      // Second action: the changed answer must be seen — a cached result
      // from the first action would wrongly pass it (decision #10).
      const secondResponse = await harness.app.inject({
        method: 'GET',
        url: '/api/me',
        headers: { [INIT_DATA_HEADER_NAME]: initData },
      });
      expect(secondResponse.statusCode).toBe(403);
      const body = secondResponse.json() as { error: { code: string } };
      expect(body.error.code).toBe('not_a_chat_member');

      // Every action triggered exactly one live check.
      expect(harness.telegramClient.membershipChecks).toEqual([
        PARTICIPANT_TELEGRAM_ID,
        PARTICIPANT_TELEGRAM_ID,
      ]);

      // The directory row stands after the rejection: the upsert ran before
      // the membership check (spec #18 order), and the second action carries
      // the same participant fields, so the row is unchanged.
      expect(readStoredParticipant(harness.database)).toMatchObject({
        telegramUserId: PARTICIPANT_TELEGRAM_ID,
      });
    }, MEMBERSHIP_RESOLVER_OPTIONS);
  });

  it('rejects invalid initData before any upsert or membership call', async () => {
    await withHarness(async (harness) => {
      // A forged signature is rejected at verification, so neither the
      // upsert nor the membership check may run for it.
      const forgedInitData = buildTestInitData({
        botToken: '9999999999:AForgedTokenThatMustNotAuthenticate',
        user: { telegramUserId: PARTICIPANT_TELEGRAM_ID, firstName: 'Impostor' },
        authDateSeconds: FRESH_AUTH_DATE_SECONDS,
      });
      const forgedResponse = await harness.app.inject({
        method: 'GET',
        url: '/api/me',
        headers: { [INIT_DATA_HEADER_NAME]: forgedInitData },
      });
      expect(forgedResponse.statusCode).toBe(401);
      expect((forgedResponse.json() as { error: { code: string } }).error.code).toBe('invalid_init_data');

      // A stale session is rejected the same way, before any membership call.
      const staleInitData = buildTestInitData({
        user: { telegramUserId: PARTICIPANT_TELEGRAM_ID, firstName: 'Nika' },
        authDateSeconds: STALE_AUTH_DATE_SECONDS,
      });
      const staleResponse = await harness.app.inject({
        method: 'GET',
        url: '/api/me',
        headers: { [INIT_DATA_HEADER_NAME]: staleInitData },
      });
      expect(staleResponse.statusCode).toBe(401);
      expect((staleResponse.json() as { error: { code: string } }).error.code).toBe('expired_init_data');

      // A request with no credentials is anonymous: also no membership call.
      await harness.app.inject({ method: 'GET', url: '/api/me' });

      // No membership check ran for any of the three, and no directory row
      // exists: initData verification precedes BOTH the upsert and the
      // membership check, so a forged or stale session leaves nothing.
      expect(harness.telegramClient.membershipChecks).toEqual([]);
      expect(readStoredParticipant(harness.database)).toBeUndefined();
    }, MEMBERSHIP_RESOLVER_OPTIONS);
  });
});