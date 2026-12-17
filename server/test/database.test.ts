import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { openDatabase, type OpenedDatabase } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { TEMPORARY_DIRECTORY_PREFIX } from './support/harness.js';

/**
 * Runs one test against a freshly opened database in a temporary directory
 * and always closes the connection and removes the directory afterwards.
 */
function withOpenedDatabase(run: (opened: OpenedDatabase) => void): void {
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

describe('database', () => {
  it('opens the SQLite file in WAL mode', () => {
    withOpenedDatabase(({ sqlite }) => {
      expect(sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    });
  });

  it('applies migrations so the users table is ready for writes', () => {
    withOpenedDatabase(({ database }) => {
      database
        .insert(users)
        .values({
          telegramUserId: 47110001,
          firstName: 'Test Participant',
          isAdmin: false,
          createdAt: '2026-12-17T00:00:00.000Z',
        })
        .run();

      const storedUser = database
        .select()
        .from(users)
        .where(eq(users.telegramUserId, 47110001))
        .get();

      expect(storedUser).toMatchObject({
        telegramUserId: 47110001,
        firstName: 'Test Participant',
        isAdmin: false,
      });
    });
  });
});