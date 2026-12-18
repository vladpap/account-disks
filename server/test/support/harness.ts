import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { Member } from '../../src/auth/member.js';
import type { MemberResolver } from '../../src/auth/middleware.js';
import { openDatabase, type AppDatabase, type OpenedDatabase } from '../../src/db/client.js';
import type { DatabaseHealthCheck } from '../../src/routes/healthz.js';
import { users } from '../../src/db/schema.js';
import { createAppLogger } from '../../src/logging/logger.js';
import { systemClock, type Clock } from '../../src/telegram/clock.js';
import type { SenderWait } from '../../src/telegram/sender-wait.js';
import { FIXTURE_TIMESTAMP } from './fixtures.js';
import { createFakeTelegramClient, type FakeTelegramClient } from './fake-telegram-client.js';
import { createImmediateSenderWait } from './sender-time.js';

/** The test member substituted by default; tests may override it. */
export const TEST_MEMBER: Member = { telegramUserId: 47110001, isAdmin: false };

/** The administrator member substituted by tests that exercise admin access. */
export const ADMINISTRATOR_MEMBER: Member = { telegramUserId: 47110002, isAdmin: true };

/** Prefix for temporary directories created by the harness and database tests. */
export const TEMPORARY_DIRECTORY_PREFIX = 'account-disks-test-';

/**
 * The dependencies the harness hands to a custom member-resolver factory
 * (issue #34, extended by #35). They are the very instances the
 * application is built with, so a resolver operating on them sees the same
 * database, clock, Telegram client, and logger.
 */
export interface HarnessResolverContext {
  /** The harness Drizzle instance, same as the application queries. */
  database: AppDatabase;
  /** The clock injected into the application. */
  clock: Clock;
  /**
   * The fake Telegram client the application was built with (issue #35);
   * a custom resolver factory wires it into the real membership check, so
   * tests control the getChatMember answers.
   */
  telegramClient: FakeTelegramClient;
  /** The logger injected into the application. */
  logger: FastifyBaseLogger;
}

/** Options for createTestHarness. */
export interface TestHarnessOptions {
  /**
   * The member every request is authenticated as. Defaults to TEST_MEMBER;
   * pass null to simulate a request without a resolved identity. Ignored
   * when memberResolver is provided.
   */
  member?: Member | null;
  /**
   * Additional members the test can switch the request identity to with
   * setMember — for flows where several roles act against the SAME
   * database in turn (e.g. an administrator deletes a card, then a
   * participant must stop seeing it). Every listed member is seeded into
   * the users table so write paths (change_log.author_id,
   * receipts.intake_author_id) pass their foreign keys for every role the
   * test acts as. Ignored when memberResolver is provided: the resolver
   * supplies identities from initData instead.
   */
  switchableMembers?: Member[];
  /**
   * Builds the member resolver for this harness, replacing the default
   * fixed-member substitution (issue #34). The factory receives the harness
   * database, clock, Telegram client, and logger (issue #35), so the
   * resolver operates on the same instances the application uses. When
   * provided, the harness does NOT seed a substituted member: the resolver
   * upserts participants itself as requests arrive.
   */
  memberResolver?: (context: HarnessResolverContext) => MemberResolver;
  /**
   * The clock injected into the application (issue #33). Defaults to
   * systemClock; rate-limit and retry tests (issues #36/#37) pass a
   * controllable clock instead of depending on real time.
   */
  clock?: Clock;
  /**
   * The logger injected into the application (issue #33). Defaults to a
   * silent logger so test output stays clean; tests that assert on log
   * output pass a logger writing to a collecting stream.
   */
  logger?: FastifyBaseLogger;
  /**
   * The pause seam injected into the application (issue #37). Defaults to
   * an immediate no-op wait so tests that do not exercise pacing stay
   * fast; pacing and 429-retry tests inject a recording wait paired with
   * a controllable clock instead.
   */
  senderWait?: SenderWait;
  /**
   * Root directory of a built SPA to serve statically (issue #40, ADR
   * 0001). When omitted, the application serves no static files and keeps
   * its API-only behavior; SPA-serving tests point it at a temporary
   * directory holding an index.html and asset fixtures.
   */
  spaDirectory?: string;
  /**
   * Database reachability probe substituted into the /healthz liveness
   * route (ticket #59). Defaults to undefined, which makes the
   * application build its real `SELECT 1` probe from the harness
   * database; tests pass a failing check to exercise the 503 contract
   * without breaking the database the rest of the application uses.
   */
  databaseHealthCheck?: DatabaseHealthCheck;
}

/**
 * Integration test harness.
 *
 * Builds the real application (no mocks) so tests exercise the same code
 * path as production: Fastify instance, SQLite database, and routing.
 * Each harness gets its own temporary database file, removed on close().
 *
 * The Telegram seams (issue #33) are substituted here: an in-memory fake
 * Telegram client (so no test reaches real Telegram, decision #15), an
 * injectable clock, and a silent logger by default.
 */
export interface TestHarness {
  /** The Fastify application under test. */
  app: FastifyInstance;
  /** The same Drizzle instance the application queries, for test seeding. */
  database: AppDatabase;
  /** Path to the temporary SQLite file backing this harness. */
  databasePath: string;
  /**
   * The data directory the application reads and writes beside the
   * database (ticket #68): the temporary directory itself, the same
   * position production gives the data directory (path.dirname of the
   * database path). Tests write the backup marker file here. Removed
   * together with the temp directory.
   */
  dataDirectory: string;
  /**
   * Root directory the `photos/` tree lives under for this harness; tests
   * inspect uploaded files here. Removed together with the temp directory.
   */
  photoDirectory: string;
  /**
   * The fake Telegram client the application was built with (issue #33);
   * tests assert on its recorded calls and control its answers.
   */
  telegramClient: FakeTelegramClient;
  /** The clock the application was built with (issue #33). */
  clock: Clock;
  /**
   * The pause seam the application was built with (issue #37); tests that
   * injected their own wait see it here, others see the immediate default.
   */
  senderWait: SenderWait;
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
 * Creates a test harness with a fresh temporary database, a substituted
 * test member (TestHarnessOptions.member), a fresh fake Telegram client,
 * and the given clock and logger (see TestHarnessOptions). When
 * TestHarnessOptions.switchableMembers lists further members, they are
 * seeded too and the test may switch the acting member mid-test with
 * setMember.
 *
 * @param options Harness options.
 * @returns The harness; call close() when the test finishes.
 */
export function createTestHarness(options: TestHarnessOptions = {}): TestHarness {
  const member = options.member === undefined ? TEST_MEMBER : options.member;
  const clock = options.clock ?? systemClock;
  const logger = options.logger ?? createAppLogger({ level: 'silent' });
  const senderWait = options.senderWait ?? createImmediateSenderWait();
  const telegramClient = createFakeTelegramClient();
  const temporaryDirectory = mkdtempSync(path.join(tmpdir(), TEMPORARY_DIRECTORY_PREFIX));
  const databasePath = path.join(temporaryDirectory, 'test.db');
  const photoDirectory = path.join(temporaryDirectory, 'photo-storage');
  // The data directory of ticket #68: derived the same way production
  // resolves it (path.dirname of the database path), so the harness
  // places the backup marker file exactly where the endpoint reads it.
  const dataDirectory = path.dirname(databasePath);
  const { database, close: closeDatabase } = openDatabase(databasePath);

  // Issue #34: when a resolver factory is supplied, the application runs the
  // real initData resolver and no substituted member is seeded — the resolver
  // upserts participants into users as authenticated requests arrive. Issue
  // #35: the context also carries the fake Telegram client and the logger, so
  // the factory can wire the real membership check into the harness seams.
  // On the fixed-member path the resolver reads the mutable current member,
  // so setMember switches the acting identity for every subsequent request.
  let currentMember: Member | null = member;
  let memberResolver: MemberResolver;
  if (options.memberResolver !== undefined) {
    memberResolver = options.memberResolver({ database, clock, telegramClient, logger });
  } else {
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
    memberResolver = () => currentMember;
  }

  const app = buildApp({
    database,
    memberResolver,
    photoStorageDirectory: photoDirectory,
    dataDirectory,
    telegramClient,
    clock,
    logger,
    senderWait,
    spaDirectory: options.spaDirectory,
    databaseHealthCheck: options.databaseHealthCheck,
  });

  return {
    app,
    database,
    databasePath,
    dataDirectory,
    photoDirectory,
    telegramClient,
    clock,
    senderWait,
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