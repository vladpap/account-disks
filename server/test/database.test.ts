import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { users } from '../src/db/schema.js';
import { withOpenedDatabase } from './support/harness.js';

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