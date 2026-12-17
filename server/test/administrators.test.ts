/**
 * Administrator management API tests (issue #31, spec #17 user stories 20
 * and 27).
 *
 * The seam is the HTTP API on a fresh temporary database (spec #17 testing
 * decisions): every test drives real requests through the harness and
 * asserts the response contract plus the users-table state, because the
 * administrator list is owned by the API, not by manual database edits.
 *
 * Covers: listing administrators (including the env-seeded first
 * administrator), granting (upsert: promote an existing user, create a row
 * for an unknown Telegram id, no-op for an existing administrator),
 * revoking (unknown user, non-administrator, last-administrator invariant,
 * self-revocation with another administrator remaining), and access
 * control (401 unauthenticated, 403 for participants).
 */
import { describe, it, expect } from 'vitest';
import { count, eq } from 'drizzle-orm';
import { ADMINISTRATOR_MEMBER, TEST_MEMBER, withHarness } from './support/harness.js';
import { FIXTURE_USER_ID, seedFixtureUser } from './support/fixtures.js';
import type { AppDatabase } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { ADMIN_FIRST_NAME_VARIABLE, ADMIN_TELEGRAM_ID_VARIABLE } from '../src/db/seed.js';
import type { AdministratorSummary } from '../src/domain/administrators.js';

/** Telegram user id of the first administrator the seed tests insert. */
const SEED_ADMIN_TELEGRAM_ID = 47110009;

/** Display name the seed tests give the first administrator. */
const SEED_ADMIN_FIRST_NAME = 'Nika Seeded';

/** Telegram user id of a second administrator the revoke tests insert. */
const SECOND_ADMIN_TELEGRAM_ID = 47110010;

/** Telegram user id of a brand-new user the grant tests create. */
const UNKNOWN_USER_TELEGRAM_ID = 47119999;

/** One entry of the administrator list response (issue #31). */
type AdministratorListEntry = AdministratorSummary;

/**
 * Runs a test body with the first-administrator seed environment set, so
 * openDatabase (called by createTestHarness) seeds the administrator.
 * Restores the previous environment afterwards, like schema.test.ts does.
 *
 * @param run The test body to run with the seed environment active.
 * @returns Whatever the test body resolves to.
 */
async function withSeededAdministratorEnvironment<T>(run: () => Promise<T>): Promise<T> {
  const previousTelegramId = process.env[ADMIN_TELEGRAM_ID_VARIABLE];
  const previousFirstName = process.env[ADMIN_FIRST_NAME_VARIABLE];
  process.env[ADMIN_TELEGRAM_ID_VARIABLE] = String(SEED_ADMIN_TELEGRAM_ID);
  process.env[ADMIN_FIRST_NAME_VARIABLE] = SEED_ADMIN_FIRST_NAME;
  try {
    return await run();
  } finally {
    if (previousTelegramId === undefined) {
      delete process.env[ADMIN_TELEGRAM_ID_VARIABLE];
    } else {
      process.env[ADMIN_TELEGRAM_ID_VARIABLE] = previousTelegramId;
    }
    if (previousFirstName === undefined) {
      delete process.env[ADMIN_FIRST_NAME_VARIABLE];
    } else {
      process.env[ADMIN_FIRST_NAME_VARIABLE] = previousFirstName;
    }
  }
}

/**
 * Inserts an additional administrator directly into the database, so tests
 * can build scenarios with more than one administrator (the harness only
 * inserts the substituted member).
 *
 * @param database The harness database to insert into.
 * @param telegramUserId The administrator's Telegram user id.
 * @param firstName The administrator's display name.
 */
function seedAdministrator(database: AppDatabase, telegramUserId: number, firstName: string): void {
  database
    .insert(users)
    .values({ telegramUserId, firstName, username: null, isAdmin: true, createdAt: new Date().toISOString() })
    .run();
}

/**
 * Counts the rows with the administrator flag in the users table.
 *
 * @param database The database to count in.
 * @returns The number of administrators.
 */
function countAdministrators(database: AppDatabase): number {
  return database
    .select({ value: count() })
    .from(users)
    .where(eq(users.isAdmin, true))
    .get()!.value;
}

/**
 * Reads one user's administrator flag from the database.
 *
 * @param database The database to read from.
 * @param telegramUserId The user to look up.
 * @returns True when the user exists and is an administrator; false when
 *   the user exists without the flag. Throws when the user is missing, so
 *   a missing row fails the test instead of reading as "not an admin".
 */
function readIsAdmin(database: AppDatabase, telegramUserId: number): boolean {
  const row = database
    .select({ isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.telegramUserId, telegramUserId))
    .get();
  if (row === undefined) {
    throw new Error(`User ${telegramUserId} is missing from the users table`);
  }
  return row.isAdmin;
}

describe('administrator list (GET /api/admins)', () => {
  it('rejects a participant with 403 forbidden', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({ method: 'GET', url: '/api/admins' });
      expect(response.statusCode).toBe(403);
      expect(response.json() as { error: { code: string } }).toEqual({
        error: { code: 'forbidden', message: 'Administrator role is required' },
      });
    });
  });

  it('rejects an unauthenticated request with 401', async () => {
    await withHarness(
      async (harness) => {
        const response = await harness.app.inject({ method: 'GET', url: '/api/admins' });
        expect(response.statusCode).toBe(401);
        expect((response.json() as { error: { code: string } }).error.code).toBe('unauthenticated');
      },
      { member: null },
    );
  });

  it('lists the administrator member of a fresh database', async () => {
    await withHarness(
      async (harness) => {
        const response = await harness.app.inject({ method: 'GET', url: '/api/admins' });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual([
          {
            telegramUserId: ADMINISTRATOR_MEMBER.telegramUserId,
            firstName: 'Test Member',
            isAdmin: true,
          },
        ]);
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('excludes users without the administrator flag', async () => {
    await withHarness(
      async (harness) => {
        seedFixtureUser(harness.database);
        const response = await harness.app.inject({ method: 'GET', url: '/api/admins' });
        expect(response.statusCode).toBe(200);
        const entries = response.json() as AdministratorListEntry[];
        expect(entries.map((entry) => entry.telegramUserId)).toEqual([
          ADMINISTRATOR_MEMBER.telegramUserId,
        ]);
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('lists the first administrator seeded from the environment', async () => {
    await withSeededAdministratorEnvironment(async () => {
      await withHarness(
        async (harness) => {
          const response = await harness.app.inject({ method: 'GET', url: '/api/admins' });
          expect(response.statusCode).toBe(200);
          const entries = response.json() as AdministratorListEntry[];
          expect(entries).toContainEqual({
            telegramUserId: SEED_ADMIN_TELEGRAM_ID,
            firstName: SEED_ADMIN_FIRST_NAME,
            isAdmin: true,
          });
          expect(readIsAdmin(harness.database, SEED_ADMIN_TELEGRAM_ID)).toBe(true);
        },
        { member: ADMINISTRATOR_MEMBER },
      );
    });
  });
});

describe('administrator grant (POST /api/admins)', () => {
  it('rejects a participant with 403 forbidden', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/admins',
        payload: { telegramUserId: UNKNOWN_USER_TELEGRAM_ID, firstName: 'New Admin' },
      });
      expect(response.statusCode).toBe(403);
      expect((response.json() as { error: { code: string } }).error.code).toBe('forbidden');
      // The rejected grant changed nothing: no user row was created.
      const createdRow = harness.database
        .select({ telegramUserId: users.telegramUserId })
        .from(users)
        .where(eq(users.telegramUserId, UNKNOWN_USER_TELEGRAM_ID))
        .get();
      expect(createdRow).toBeUndefined();
    });
  });

  it('rejects an unauthenticated request with 401', async () => {
    await withHarness(
      async (harness) => {
        const response = await harness.app.inject({
          method: 'POST',
          url: '/api/admins',
          payload: { telegramUserId: UNKNOWN_USER_TELEGRAM_ID, firstName: 'New Admin' },
        });
        expect(response.statusCode).toBe(401);
        expect((response.json() as { error: { code: string } }).error.code).toBe('unauthenticated');
      },
      { member: null },
    );
  });

  it('promotes an existing non-administrator user', async () => {
    await withHarness(
      async (harness) => {
        seedFixtureUser(harness.database);
        const response = await harness.app.inject({
          method: 'POST',
          url: '/api/admins',
          payload: { telegramUserId: FIXTURE_USER_ID, firstName: 'Fixture User' },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
          telegramUserId: FIXTURE_USER_ID,
          firstName: 'Fixture User',
          isAdmin: true,
        });
        expect(readIsAdmin(harness.database, FIXTURE_USER_ID)).toBe(true);

        const listResponse = await harness.app.inject({ method: 'GET', url: '/api/admins' });
        const entries = listResponse.json() as AdministratorListEntry[];
        expect(entries.map((entry) => entry.telegramUserId)).toEqual([
          ADMINISTRATOR_MEMBER.telegramUserId,
          FIXTURE_USER_ID,
        ]);
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('creates a user row for an unknown Telegram id', async () => {
    await withHarness(
      async (harness) => {
        const response = await harness.app.inject({
          method: 'POST',
          url: '/api/admins',
          payload: { telegramUserId: UNKNOWN_USER_TELEGRAM_ID, firstName: 'New Admin' },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
          telegramUserId: UNKNOWN_USER_TELEGRAM_ID,
          firstName: 'New Admin',
          isAdmin: true,
        });

        const createdRow = harness.database
          .select()
          .from(users)
          .where(eq(users.telegramUserId, UNKNOWN_USER_TELEGRAM_ID))
          .get();
        expect(createdRow).toMatchObject({
          telegramUserId: UNKNOWN_USER_TELEGRAM_ID,
          firstName: 'New Admin',
          username: null,
          isAdmin: true,
        });
        expect(createdRow!.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

        const listResponse = await harness.app.inject({ method: 'GET', url: '/api/admins' });
        const entries = listResponse.json() as AdministratorListEntry[];
        expect(entries.map((entry) => entry.telegramUserId)).toEqual([
          ADMINISTRATOR_MEMBER.telegramUserId,
          UNKNOWN_USER_TELEGRAM_ID,
        ]);
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('treats granting to an existing administrator as a success no-op', async () => {
    await withHarness(
      async (harness) => {
        const response = await harness.app.inject({
          method: 'POST',
          url: '/api/admins',
          payload: { telegramUserId: ADMINISTRATOR_MEMBER.telegramUserId, firstName: 'Test Member' },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
          telegramUserId: ADMINISTRATOR_MEMBER.telegramUserId,
          firstName: 'Test Member',
          isAdmin: true,
        });
        expect(countAdministrators(harness.database)).toBe(1);
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('rejects an invalid body with 400 validation_failed', async () => {
    await withHarness(
      async (harness) => {
        const invalidBodies: Record<string, unknown>[] = [
          {},
          { firstName: 'New Admin' },
          { telegramUserId: UNKNOWN_USER_TELEGRAM_ID },
          { telegramUserId: 0, firstName: 'New Admin' },
          { telegramUserId: -1, firstName: 'New Admin' },
          { telegramUserId: UNKNOWN_USER_TELEGRAM_ID, firstName: '' },
          { telegramUserId: UNKNOWN_USER_TELEGRAM_ID, firstName: '   ' },
        ];
        for (const body of invalidBodies) {
          const response = await harness.app.inject({ method: 'POST', url: '/api/admins', payload: body });
          expect(response.statusCode).toBe(400);
          expect((response.json() as { error: { code: string } }).error.code).toBe('validation_failed');
        }
        expect(countAdministrators(harness.database)).toBe(1);
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });
});

describe('administrator revoke (DELETE /api/admins/:telegramUserId)', () => {
  it('rejects a participant with 403 forbidden', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'DELETE',
        url: `/api/admins/${ADMINISTRATOR_MEMBER.telegramUserId}`,
      });
      expect(response.statusCode).toBe(403);
      expect((response.json() as { error: { code: string } }).error.code).toBe('forbidden');
      // The rejected revoke changed nothing: the member is still not an
      // administrator (the participant harness has no administrators at
      // all).
      expect(countAdministrators(harness.database)).toBe(0);
      expect(readIsAdmin(harness.database, TEST_MEMBER.telegramUserId)).toBe(false);
    });
  });

  it('rejects an unauthenticated request with 401', async () => {
    await withHarness(
      async (harness) => {
        const response = await harness.app.inject({
          method: 'DELETE',
          url: `/api/admins/${ADMINISTRATOR_MEMBER.telegramUserId}`,
        });
        expect(response.statusCode).toBe(401);
        expect((response.json() as { error: { code: string } }).error.code).toBe('unauthenticated');
      },
      { member: null },
    );
  });

  it('rejects an unknown user with 404 user_not_found', async () => {
    await withHarness(
      async (harness) => {
        const response = await harness.app.inject({
          method: 'DELETE',
          url: `/api/admins/${UNKNOWN_USER_TELEGRAM_ID}`,
        });
        expect(response.statusCode).toBe(404);
        expect((response.json() as { error: { code: string } }).error.code).toBe('user_not_found');
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('rejects a user without the administrator flag with 409 not_an_administrator', async () => {
    await withHarness(
      async (harness) => {
        seedFixtureUser(harness.database);
        const response = await harness.app.inject({
          method: 'DELETE',
          url: `/api/admins/${FIXTURE_USER_ID}`,
        });
        expect(response.statusCode).toBe(409);
        expect((response.json() as { error: { code: string } }).error.code).toBe('not_an_administrator');
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('revokes an administrator when another administrator remains', async () => {
    await withHarness(
      async (harness) => {
        seedAdministrator(harness.database, SECOND_ADMIN_TELEGRAM_ID, 'Second Admin');
        const response = await harness.app.inject({
          method: 'DELETE',
          url: `/api/admins/${SECOND_ADMIN_TELEGRAM_ID}`,
        });
        expect(response.statusCode).toBe(204);
        expect(readIsAdmin(harness.database, SECOND_ADMIN_TELEGRAM_ID)).toBe(false);
        expect(countAdministrators(harness.database)).toBe(1);

        const listResponse = await harness.app.inject({ method: 'GET', url: '/api/admins' });
        const entries = listResponse.json() as AdministratorListEntry[];
        expect(entries.map((entry) => entry.telegramUserId)).toEqual([
          ADMINISTRATOR_MEMBER.telegramUserId,
        ]);
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('allows self-revocation while another administrator remains', async () => {
    await withHarness(
      async (harness) => {
        seedAdministrator(harness.database, SECOND_ADMIN_TELEGRAM_ID, 'Second Admin');
        const response = await harness.app.inject({
          method: 'DELETE',
          url: `/api/admins/${ADMINISTRATOR_MEMBER.telegramUserId}`,
        });
        expect(response.statusCode).toBe(204);
        expect(readIsAdmin(harness.database, ADMINISTRATOR_MEMBER.telegramUserId)).toBe(false);
        expect(countAdministrators(harness.database)).toBe(1);
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('rejects revoking the last administrator (invariant: at least one remains)', async () => {
    await withHarness(
      async (harness) => {
        const response = await harness.app.inject({
          method: 'DELETE',
          url: `/api/admins/${ADMINISTRATOR_MEMBER.telegramUserId}`,
        });
        expect(response.statusCode).toBe(409);
        expect((response.json() as { error: { code: string } }).error.code).toBe('last_administrator');
        expect(readIsAdmin(harness.database, ADMINISTRATOR_MEMBER.telegramUserId)).toBe(true);

        const listResponse = await harness.app.inject({ method: 'GET', url: '/api/admins' });
        const entries = listResponse.json() as AdministratorListEntry[];
        expect(entries.map((entry) => entry.telegramUserId)).toEqual([
          ADMINISTRATOR_MEMBER.telegramUserId,
        ]);
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('rejects a malformed Telegram user id with 400 validation_failed', async () => {
    await withHarness(
      async (harness) => {
        const response = await harness.app.inject({ method: 'DELETE', url: '/api/admins/not-a-number' });
        expect(response.statusCode).toBe(400);
        expect((response.json() as { error: { code: string } }).error.code).toBe('validation_failed');
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });
});