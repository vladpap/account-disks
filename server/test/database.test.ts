import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client.js';
import { users } from '../src/db/schema.js';

/**
 * Creates an isolated temporary directory for one database test.
 * The caller is responsible for removing it.
 */
function createTemporaryDirectory(): string {
  return mkdtempSync(path.join(tmpdir(), 'account-disks-db-test-'));
}

describe('database', () => {
  it('opens the SQLite file in WAL mode', () => {
    const directory = createTemporaryDirectory();
    try {
      const { sqlite, close } = openDatabase(path.join(directory, 'test.db'));
      try {
        expect(sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
      } finally {
        close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('applies migrations so the users table is ready for writes', () => {
    const directory = createTemporaryDirectory();
    try {
      const { database, close } = openDatabase(path.join(directory, 'test.db'));
      try {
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
      } finally {
        close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});