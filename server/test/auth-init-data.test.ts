/**
 * Integration tests for initData-based member identification (issue #34).
 *
 * The agreed seam (issue #18, Testing Decisions): "the application with a
 * substituted Telegram client and injected clocks", driven through the HTTP
 * API. Unlike the rest of the suite, these tests swap the substituted
 * member resolver for the REAL production resolver (createTelegramMemberResolver)
 * built from a test bot token and a fixed clock, so the whole path — header
 * parsing, HMAC verification, auth_date freshness, and the users upsert —
 * runs exactly as it does in production (decision #15: no real Telegram).
 *
 * The member the resolver produces is observed through a protected probe
 * route (the same pattern as test/auth.test.ts): it must be the participant
 * id plus the isAdmin flag the client needs to hide CRM admin pages (#20).
 */
import { Writable } from 'node:stream';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createTelegramMemberResolver } from '../src/auth/telegram-member-resolver.js';
import { requireMember } from '../src/auth/middleware.js';
import { users } from '../src/db/schema.js';
import { createAppLogger } from '../src/logging/logger.js';
import { INIT_DATA_HEADER_NAME } from '../src/telegram/init-data.js';
import { buildTestInitData, TEST_BOT_TOKEN } from './support/init-data-fixture.js';
import { withHarness, type HarnessResolverContext, type TestHarness } from './support/harness.js';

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
const PARTICIPANT_TELEGRAM_ID = 47110099;

/** The administrator id seeded before a request that must resolve as admin. */
const ADMINISTRATOR_TELEGRAM_ID = 47110098;

/** A writable stream that collects everything written to it, for log tests. */
class CollectingStream extends Writable {
  readonly writtenChunks: string[] = [];

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.writtenChunks.push(chunk.toString());
    callback();
  }

  /** All collected output as one string. */
  allText(): string {
    return this.writtenChunks.join('');
  }
}

/**
 * Registers a probe route that reports the authenticated member, guarded by
 * requireMember, so tests observe the resolved member through the HTTP seam
 * (the same pattern as test/auth.test.ts).
 */
function registerProtectedProbe(harness: TestHarness): void {
  harness.app.get('/protected', { preHandler: requireMember }, (request) => request.member);
}

/**
 * The harness options that run the REAL initData resolver (issue #34): a
 * fixed clock and the production resolver over the harness database and the
 * test bot token.
 */
const REAL_RESOLVER_OPTIONS = {
  clock: { now: () => FIXED_NOW },
  memberResolver: (context: HarnessResolverContext) =>
    createTelegramMemberResolver({ database: context.database, botToken: TEST_BOT_TOKEN, clock: context.clock }),
};

describe('initData member identification (issue #34)', () => {
  it('upserts the participant and returns the member with id and isAdmin on valid initData', async () => {
    await withHarness(async (harness) => {
      registerProtectedProbe(harness);

      const initData = buildTestInitData({
        user: { telegramUserId: PARTICIPANT_TELEGRAM_ID, firstName: 'Nika', username: 'nika_tester' },
        authDateSeconds: FRESH_AUTH_DATE_SECONDS,
      });

      const response = await harness.app.inject({
        method: 'GET',
        url: '/protected',
        headers: { [INIT_DATA_HEADER_NAME]: initData },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ telegramUserId: PARTICIPANT_TELEGRAM_ID, isAdmin: false });

      // The participant is now in the users directory, attributed by id.
      const storedUser = harness.database
        .select()
        .from(users)
        .where(eq(users.telegramUserId, PARTICIPANT_TELEGRAM_ID))
        .get();
      expect(storedUser).toMatchObject({
        telegramUserId: PARTICIPANT_TELEGRAM_ID,
        firstName: 'Nika',
        username: 'nika_tester',
        isAdmin: false,
      });
    }, REAL_RESOLVER_OPTIONS);
  });

  it('updates the stored name on re-entry without duplicating the row', async () => {
    await withHarness(async (harness) => {
      registerProtectedProbe(harness);

      const firstEntry = buildTestInitData({
        user: { telegramUserId: PARTICIPANT_TELEGRAM_ID, firstName: 'Old Name' },
        authDateSeconds: FRESH_AUTH_DATE_SECONDS,
      });
      await harness.app.inject({
        method: 'GET',
        url: '/protected',
        headers: { [INIT_DATA_HEADER_NAME]: firstEntry },
      });

      const secondEntry = buildTestInitData({
        user: { telegramUserId: PARTICIPANT_TELEGRAM_ID, firstName: 'New Name', username: 'new_name' },
        authDateSeconds: FRESH_AUTH_DATE_SECONDS,
      });
      const response = await harness.app.inject({
        method: 'GET',
        url: '/protected',
        headers: { [INIT_DATA_HEADER_NAME]: secondEntry },
      });

      expect(response.statusCode).toBe(200);
      const storedUsers = harness.database
        .select()
        .from(users)
        .where(eq(users.telegramUserId, PARTICIPANT_TELEGRAM_ID))
        .all();
      expect(storedUsers).toHaveLength(1);
      expect(storedUsers[0]).toMatchObject({
        firstName: 'New Name',
        username: 'new_name',
        createdAt: FIXED_NOW.toISOString(),
      });
    }, REAL_RESOLVER_OPTIONS);
  });

  it('returns isAdmin true for a participant already flagged as administrator', async () => {
    await withHarness(async (harness) => {
      registerProtectedProbe(harness);

      // Seed the administrator the way the first-administrator seed does.
      harness.database
        .insert(users)
        .values({
          telegramUserId: ADMINISTRATOR_TELEGRAM_ID,
          firstName: 'Admin',
          isAdmin: true,
          createdAt: FIXED_NOW.toISOString(),
        })
        .run();

      const initData = buildTestInitData({
        user: { telegramUserId: ADMINISTRATOR_TELEGRAM_ID, firstName: 'Admin' },
        authDateSeconds: FRESH_AUTH_DATE_SECONDS,
      });

      const response = await harness.app.inject({
        method: 'GET',
        url: '/protected',
        headers: { [INIT_DATA_HEADER_NAME]: initData },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ telegramUserId: ADMINISTRATOR_TELEGRAM_ID, isAdmin: true });

      // Re-entry must not demote the administrator: the admin list belongs
      // to the web interface (decision #3), not to the sign-in path.
      const storedUser = harness.database
        .select({ isAdmin: users.isAdmin })
        .from(users)
        .where(eq(users.telegramUserId, ADMINISTRATOR_TELEGRAM_ID))
        .get();
      expect(storedUser?.isAdmin).toBe(true);
    }, REAL_RESOLVER_OPTIONS);
  });

  it('rejects initData signed with a different bot token with a structured 401', async () => {
    await withHarness(async (harness) => {
      registerProtectedProbe(harness);

      // Signed under a foreign token, so the hash must not verify.
      const forgedInitData = buildTestInitData({
        botToken: '9999999999:AForgedTokenThatMustNotAuthenticate',
        user: { telegramUserId: PARTICIPANT_TELEGRAM_ID, firstName: 'Impostor' },
        authDateSeconds: FRESH_AUTH_DATE_SECONDS,
      });

      const response = await harness.app.inject({
        method: 'GET',
        url: '/protected',
        headers: { [INIT_DATA_HEADER_NAME]: forgedInitData },
      });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('invalid_init_data');

      // A rejected session must not create or touch the directory.
      const storedUser = harness.database
        .select()
        .from(users)
        .where(eq(users.telegramUserId, PARTICIPANT_TELEGRAM_ID))
        .get();
      expect(storedUser).toBeUndefined();
    }, REAL_RESOLVER_OPTIONS);
  });

  it('rejects initData whose fields were tampered with after signing', async () => {
    await withHarness(async (harness) => {
      registerProtectedProbe(harness);

      const validInitData = buildTestInitData({
        user: { telegramUserId: PARTICIPANT_TELEGRAM_ID, firstName: 'Nika' },
        authDateSeconds: FRESH_AUTH_DATE_SECONDS,
      });
      // Swap the signed auth_date for a fresher one: the signature no longer
      // matches the field set, so verification must fail.
      const tamperedInitData = validInitData.replace(
        `auth_date=${FRESH_AUTH_DATE_SECONDS}`,
        `auth_date=${FRESH_AUTH_DATE_SECONDS + 3600}`,
      );

      const response = await harness.app.inject({
        method: 'GET',
        url: '/protected',
        headers: { [INIT_DATA_HEADER_NAME]: tamperedInitData },
      });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('invalid_init_data');
    }, REAL_RESOLVER_OPTIONS);
  });

  it('rejects a stale auth_date with a structured 401 even when the signature is valid', async () => {
    await withHarness(async (harness) => {
      registerProtectedProbe(harness);

      const staleInitData = buildTestInitData({
        user: { telegramUserId: PARTICIPANT_TELEGRAM_ID, firstName: 'Nika' },
        authDateSeconds: STALE_AUTH_DATE_SECONDS,
      });

      const response = await harness.app.inject({
        method: 'GET',
        url: '/protected',
        headers: { [INIT_DATA_HEADER_NAME]: staleInitData },
      });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('expired_init_data');

      const storedUser = harness.database
        .select()
        .from(users)
        .where(eq(users.telegramUserId, PARTICIPANT_TELEGRAM_ID))
        .get();
      expect(storedUser).toBeUndefined();
    }, REAL_RESOLVER_OPTIONS);
  });

  it('treats a request without the initData header as unauthenticated', async () => {
    await withHarness(async (harness) => {
      registerProtectedProbe(harness);

      const response = await harness.app.inject({ method: 'GET', url: '/protected' });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unauthenticated');
    }, REAL_RESOLVER_OPTIONS);
  });

  it('lets a valid initData through a real route guard so the action runs', async () => {
    // The probe routes prove member resolution; this proves the resolved
    // member satisfies the real requireMember guard, so an actual API action
    // (issue #34: "the action is performed") runs under initData auth.
    await withHarness(async (harness) => {
      const initData = buildTestInitData({
        user: { telegramUserId: PARTICIPANT_TELEGRAM_ID, firstName: 'Nika' },
        authDateSeconds: FRESH_AUTH_DATE_SECONDS,
      });

      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/media-types',
        headers: { [INIT_DATA_HEADER_NAME]: initData },
      });

      expect(response.statusCode).toBe(200);
      const mediaTypes = response.json() as { id: number; name: string }[];
      expect(Array.isArray(mediaTypes)).toBe(true);
      // The seed migration creates the four reference media types.
      expect(mediaTypes.map((mediaType) => mediaType.name)).toContain('диск');
    }, REAL_RESOLVER_OPTIONS);
  });

  it('keeps the bot token and the initData value out of the logs', async () => {
    // Fastify writes a request log line per request (issue #33); the
    // initData header is the leak vector under test, alongside the bot
    // token the resolver holds (issue #18, decision #16).
    const stream = new CollectingStream();
    const logger = createAppLogger({ destination: stream, level: 'info' });

    await withHarness(
      async (harness) => {
        registerProtectedProbe(harness);

        const initData = buildTestInitData({
          user: { telegramUserId: PARTICIPANT_TELEGRAM_ID, firstName: 'Nika' },
          authDateSeconds: FRESH_AUTH_DATE_SECONDS,
        });

        await harness.app.inject({
          method: 'GET',
          url: '/protected',
          headers: { [INIT_DATA_HEADER_NAME]: initData },
        });
      },
      { ...REAL_RESOLVER_OPTIONS, logger },
    );

    const logText = stream.allText();
    // Sanity: request logging actually happened, so the absence assertions
    // below are not vacuously true.
    expect(logText).toContain('/protected');
    expect(logText).not.toContain(TEST_BOT_TOKEN);
    expect(logText).not.toContain('auth_date=');
    expect(logText).not.toContain('hash=');
  });
});