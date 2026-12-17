import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { Member } from '../../src/auth/member.js';
import { openDatabase, type AppDatabase, type OpenedDatabase } from '../../src/db/client.js';
import { users } from '../../src/db/schema.js';
import { FIXTURE_TIMESTAMP } from './fixtures.js';

/** The test member substituted by default; tests may override it. */
export const TEST_MEMBER: Member = { telegramUserId: 47110001, isAdmin: false };

/** The administrator member substituted by tests that exercise admin access. */
export const ADMINISTRATOR_MEMBER: Member = { telegramUserId: 47110002, isAdmin: true };

/** Prefix for temporary directories created by the harness and database tests. */
export const TEMPORARY_DIRECTORY_PREFIX = 'account-disks-test-';

/** Options for createTestHarness. */
export interface TestHarnessOptions {
  /**
   * The member every request is authenticated as. Defaults to TEST_MEMBER;
   * pass null to simulate a request without a resolved identity.
   */
  member?: Member | null;
  /**
   * Additional members the test can switch the request identity to with
   * setMember — for flows where several roles act against the SAME
   * database in turn (e.g. an administrator deletes a card, then a
   * participant must stop seeing it). Every listed member is seeded into
   * the users table so write paths (change_log.author_id,
   * receipts.intake_author_id) pass their foreign keys for every role the
   * test acts as.
   */
  switchableMembers?: Member[];
}

/**
 * Integration test harness.
 *
 * Builds the real application (no mocks) so tests exercise the same code
 * path as production: Fastify instance, SQLite database, and routing.
 * Each harness gets its own temporary database file, removed on close().
 */
export interface TestHarness {
  /** The Fastify application under test. */
  app: FastifyInstance;
  /** The same Drizzle instance the application queries, for test seeding. */
  database: AppDatabase;
  /** Path to the temporary SQLite file backing this harness. */
  databasePath: string;
  /**
   * Root directory the `photos/` tree lives under for this harness; tests
   * inspect uploaded files here. Removed together with the temp directory.
   */
  photoDirectory: string;
  /** Starts a real HTTP server on an ephemeral port; returns the base URL. */
  listen(): Promise<string>;
  /**
   * Sets the member every subsequent request is authenticated as. Useful
   * when one test drives the same database from several roles in turn.
   * Members switched to should be the initial member or listed in
   * TestHarnessOptions.switchableMembers, so their users rows exist and
   * write paths pass their foreign keys.
   */
  setMember(member: Member | null): void;
  /** Stops the application and releases all resources, including the database. */
  close(): Promise<void>;
}

/**
 * Inserts a member into the users table so write paths
 * (projects.created_by, receipts.intake_author_id, change_log.author_id)
 * pass their foreign keys for that member. Production gets the same row
 * from the Telegram-integration upsert; tests get it from the harness for
 * the initial member and every switchable member.
 *
 * @param database The harness database to insert into.
 * @param member The member to seed; the harness never passes null here.
 */
function seedHarnessMember(database: AppDatabase, member: Member): void {
  database
    .insert(users)
    .values({
      telegramUserId: member.telegramUserId,
      firstName: 'Test Member',
      isAdmin: member.isAdmin,
      createdAt: FIXTURE_TIMESTAMP,
    })
    .run();
}

/**
 * Creates a test harness with a fresh temporary database and a substituted
 * test member (see TestHarnessOptions.member). When
 * TestHarnessOptions.switchableMembers lists further members, they are
 * seeded too and the test may switch the acting member mid-test with
 * setMember.
 *
 * @param options Harness options.
 * @returns The harness; call close() when the test finishes.
 */
export function createTestHarness(options: TestHarnessOptions = {}): TestHarness {
  const member = options.member === undefined ? TEST_MEMBER : options.member;
  const temporaryDirectory = mkdtempSync(path.join(tmpdir(), TEMPORARY_DIRECTORY_PREFIX));
  const databasePath = path.join(temporaryDirectory, 'test.db');
  const photoDirectory = path.join(temporaryDirectory, 'photo-storage');
  const { database, close: closeDatabase } = openDatabase(databasePath);

  // Seed the initial member and every switchable member once each, so
  // foreign keys pass for every role the test may act as.
  const membersToSeed = new Map<number, Member>();
  if (member !== null) {
    membersToSeed.set(member.telegramUserId, member);
  }
  for (const switchableMember of options.switchableMembers ?? []) {
    membersToSeed.set(switchableMember.telegramUserId, switchableMember);
  }
  for (const memberToSeed of membersToSeed.values()) {
    seedHarnessMember(database, memberToSeed);
  }

  // The resolver reads the mutable current member, so setMember switches
  // the acting identity for every subsequent request.
  let currentMember: Member | null = member;
  const app = buildApp({
    database,
    memberResolver: () => currentMember,
    photoStorageDirectory: photoDirectory,
  });

  return {
    app,
    database,
    databasePath,
    photoDirectory,
    async listen() {
      await app.listen({ port: 0, host: '127.0.0.1' });
      const address = app.server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('Expected the server to listen on a TCP port');
      }
      return `http://127.0.0.1:${address.port}`;
    },
    setMember(nextMember) {
      currentMember = nextMember;
    },
    async close() {
      await app.close();
      closeDatabase();
      rmSync(temporaryDirectory, { recursive: true, force: true });
    },
  };
}

/**
 * Runs one test against a freshly opened database in a temporary directory
 * and always closes the connection and removes the directory afterwards.
 *
 * Used by database-level tests that do not need the HTTP application.
 *
 * @param run The test body; receives the opened database.
 */
export function withOpenedDatabase(run: (opened: OpenedDatabase) => void): void {
  const temporaryDirectory = mkdtempSync(path.join(tmpdir(), TEMPORARY_DIRECTORY_PREFIX));
  try {
    const opened = openDatabase(path.join(temporaryDirectory, 'test.db'));
    try {
      run(opened);
    } finally {
      opened.close();
    }
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

/**
 * Runs one test against a database file path inside a fresh temporary
 * directory, and always removes the directory afterwards.
 *
 * Unlike withOpenedDatabase, the file is not opened for the test: tests that
 * open the same database file several times (or change it between opens)
 * drive openDatabase themselves.
 *
 * @param run The test body; receives the path to the database file.
 */
export function withTemporaryDatabaseFile(run: (databasePath: string) => void): void {
  const temporaryDirectory = mkdtempSync(path.join(tmpdir(), TEMPORARY_DIRECTORY_PREFIX));
  try {
    run(path.join(temporaryDirectory, 'test.db'));
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

/**
 * Runs one test against a fresh harness and always closes it afterwards.
 *
 * @param run The test body; receives the harness.
 * @param options Harness options (e.g. a substituted member).
 */
export async function withHarness(
  run: (harness: TestHarness) => Promise<void>,
  options: TestHarnessOptions = {},
): Promise<void> {
  const harness = createTestHarness(options);
  try {
    await run(harness);
  } finally {
    await harness.close();
  }
}