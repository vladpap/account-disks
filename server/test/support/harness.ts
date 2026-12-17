import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { Member } from '../../src/auth/member.js';
import { openDatabase, type AppDatabase, type OpenedDatabase } from '../../src/db/client.js';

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
  /** Starts a real HTTP server on an ephemeral port; returns the base URL. */
  listen(): Promise<string>;
  /** Stops the application and releases all resources, including the database. */
  close(): Promise<void>;
}

/**
 * Creates a test harness with a fresh temporary database and a substituted
 * test member (see TestHarnessOptions.member).
 *
 * @param options Harness options.
 * @returns The harness; call close() when the test finishes.
 */
export function createTestHarness(options: TestHarnessOptions = {}): TestHarness {
  const member = options.member === undefined ? TEST_MEMBER : options.member;
  const temporaryDirectory = mkdtempSync(path.join(tmpdir(), TEMPORARY_DIRECTORY_PREFIX));
  const databasePath = path.join(temporaryDirectory, 'test.db');
  const { database, close: closeDatabase } = openDatabase(databasePath);
  const app = buildApp({ database, memberResolver: () => member });

  return {
    app,
    database,
    databasePath,
    async listen() {
      await app.listen({ port: 0, host: '127.0.0.1' });
      const address = app.server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('Expected the server to listen on a TCP port');
      }
      return `http://127.0.0.1:${address.port}`;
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