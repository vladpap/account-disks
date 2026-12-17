import { count, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client.js';
import { changeLog, mediaTypes, outbox, projects, receipts, users } from '../src/db/schema.js';
import { ADMIN_FIRST_NAME_VARIABLE, ADMIN_TELEGRAM_ID_VARIABLE } from '../src/db/seed.js';
import {
  FIXTURE_PROJECT_NAME,
  FIXTURE_TIMESTAMP,
  insertFixtureRows,
} from './support/fixtures.js';
import { withOpenedDatabase, withTemporaryDatabaseFile } from './support/harness.js';

/**
 * Schema tests (issue #23): the six tables of docs/data-model.md with their
 * CHECK and UNIQUE constraints, the recommended indexes, and the seeds —
 * the four media types and the first administrator. All tests run against
 * real temporary SQLite databases through openDatabase, the production
 * entry point for databases.
 */

/** Telegram user id used by the first-administrator seed tests. */
const SEED_ADMIN_TELEGRAM_ID = 47110002;

/** Display name used by the first-administrator seed tests. */
const SEED_ADMIN_FIRST_NAME = 'Nika';

/**
 * Runs `run` with the first-administrator environment variables set to the
 * given values (undefined removes the variable), then restores the previous
 * environment so other tests stay unaffected.
 */
function runWithAdministratorEnvironment(
  adminTelegramId: string | undefined,
  adminFirstName: string | undefined,
  run: () => void,
): void {
  const desiredValues: Record<string, string | undefined> = {
    [ADMIN_TELEGRAM_ID_VARIABLE]: adminTelegramId,
    [ADMIN_FIRST_NAME_VARIABLE]: adminFirstName,
  };
  const previousValues = Object.entries(desiredValues).map(
    ([name, value]) => [name, process.env[name]] as const,
  );
  for (const [name, value] of Object.entries(desiredValues)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  try {
    run();
  } finally {
    for (const [name, previousValue] of previousValues) {
      if (previousValue === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = previousValue;
      }
    }
  }
}

describe('schema', () => {
  it('creates all six tables from the data model', () => {
    withOpenedDatabase(({ sqlite }) => {
      const tableNames = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => (row as { name: string }).name);

      expect(tableNames).toEqual(
        expect.arrayContaining(['users', 'projects', 'media_types', 'receipts', 'change_log', 'outbox']),
      );
    });
  });

  it('creates the recommended indexes', () => {
    withOpenedDatabase(({ sqlite }) => {
      const indexNames = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all()
        .map((row) => (row as { name: string }).name);

      expect(indexNames).toEqual(
        expect.arrayContaining([
          'receipts_project_id_index',
          'receipts_handover_date_index',
          'change_log_receipt_id_index',
          'outbox_status_index',
        ]),
      );
    });
  });

  it('stores no status field on receipts: statuses derive from dates', () => {
    withOpenedDatabase(({ sqlite }) => {
      const columnNames = (sqlite.pragma('table_info(receipts)') as { name: string }[]).map(
        (row) => row.name,
      );

      expect(columnNames).not.toContain('status');
    });
  });

  it('seeds the four media types', () => {
    withOpenedDatabase(({ database }) => {
      const seededNames = database.select({ name: mediaTypes.name }).from(mediaTypes).all().map((row) => row.name);

      expect(seededNames.sort()).toEqual(['DVD', 'HDCAM-кассета', 'LTO-кассета', 'диск']);
    });
  });

  it('seeds the first administrator from ADMIN_TELEGRAM_ID', () => {
    runWithAdministratorEnvironment(String(SEED_ADMIN_TELEGRAM_ID), SEED_ADMIN_FIRST_NAME, () => {
      withOpenedDatabase(({ database }) => {
        const seededAdmin = database
          .select()
          .from(users)
          .where(eq(users.telegramUserId, SEED_ADMIN_TELEGRAM_ID))
          .get();

        expect(seededAdmin).toMatchObject({
          telegramUserId: SEED_ADMIN_TELEGRAM_ID,
          firstName: SEED_ADMIN_FIRST_NAME,
          isAdmin: true,
        });
      });
    });
  });

  it('does not duplicate the first administrator across reopens', () => {
    withTemporaryDatabaseFile((databasePath) => {
      runWithAdministratorEnvironment(String(SEED_ADMIN_TELEGRAM_ID), undefined, () => {
        // First open seeds the administrator; later opens must leave the
        // existing users untouched (the seed is one-shot).
        openDatabase(databasePath).close();
        openDatabase(databasePath).close();

        const reopened = openDatabase(databasePath);
        try {
          const adminCount = reopened.database
            .select({ value: count() })
            .from(users)
            .where(eq(users.isAdmin, true))
            .get()!.value;
          expect(adminCount).toBe(1);
        } finally {
          reopened.close();
        }
      });
    });
  });

  it('keeps a demoted administrator demoted across reopens', () => {
    withTemporaryDatabaseFile((databasePath) => {
      runWithAdministratorEnvironment(String(SEED_ADMIN_TELEGRAM_ID), undefined, () => {
        openDatabase(databasePath).close();

        // The web interface demotes the first administrator (decision #3:
        // the admin list is managed there, not by the seed).
        const demoting = openDatabase(databasePath);
        demoting.database
          .update(users)
          .set({ isAdmin: false })
          .where(eq(users.telegramUserId, SEED_ADMIN_TELEGRAM_ID))
          .run();
        demoting.close();

        // Reopening with the seed environment still set must not silently
        // re-promote the demoted user.
        const reopening = openDatabase(databasePath);
        try {
          const storedAdmin = reopening.database
            .select()
            .from(users)
            .where(eq(users.telegramUserId, SEED_ADMIN_TELEGRAM_ID))
            .get();
          expect(storedAdmin?.isAdmin).toBe(false);
        } finally {
          reopening.close();
        }
      });
    });
  });

  it('seeds no administrator when ADMIN_TELEGRAM_ID is absent', () => {
    runWithAdministratorEnvironment(undefined, undefined, () => {
      withOpenedDatabase(({ database }) => {
        const userCount = database.select({ value: count() }).from(users).get()!.value;
        expect(userCount).toBe(0);
      });
    });
  });
});

describe('check constraints', () => {
  it('rejects a receipt quantity below 1', () => {
    withOpenedDatabase((opened) => {
      const fixtures = insertFixtureRows(opened.database);

      expect(() =>
        opened.database
          .insert(receipts)
          .values({
            kind: 'intake',
            mediaTypeId: fixtures.mediaTypeId,
            quantity: 0,
            projectId: fixtures.projectId,
            intakeDate: '2026-12-17',
            intakeAuthorId: fixtures.userId,
            photoPath: 'photos/2026-12/zero.jpg',
            createdAt: FIXTURE_TIMESTAMP,
          })
          .run(),
      ).toThrow(/CHECK constraint failed/);
    });
  });

  it('rejects an unknown receipt kind', () => {
    withOpenedDatabase((opened) => {
      const fixtures = insertFixtureRows(opened.database);

      expect(() =>
        opened.database
          .insert(receipts)
          .values({
            kind: 'donated',
            mediaTypeId: fixtures.mediaTypeId,
            quantity: 1,
            projectId: fixtures.projectId,
            intakeDate: '2026-12-17',
            intakeAuthorId: fixtures.userId,
            photoPath: 'photos/2026-12/unknown-kind.jpg',
            createdAt: FIXTURE_TIMESTAMP,
          })
          .run(),
      ).toThrow(/CHECK constraint failed/);
    });
  });

  it('rejects an unknown change-log action', () => {
    withOpenedDatabase((opened) => {
      const fixtures = insertFixtureRows(opened.database);

      expect(() =>
        opened.database
          .insert(changeLog)
          .values({
            receiptId: fixtures.receiptId,
            timestamp: FIXTURE_TIMESTAMP,
            authorId: fixtures.userId,
            action: 'destroyed',
          })
          .run(),
      ).toThrow(/CHECK constraint failed/);
    });
  });

  it('rejects an unknown outbox event', () => {
    withOpenedDatabase((opened) => {
      const fixtures = insertFixtureRows(opened.database);

      expect(() =>
        opened.database
          .insert(outbox)
          .values({
            event: 'exploded',
            receiptId: fixtures.receiptId,
            createdAt: FIXTURE_TIMESTAMP,
          })
          .run(),
      ).toThrow(/CHECK constraint failed/);
    });
  });

  it('rejects an unknown outbox status', () => {
    withOpenedDatabase((opened) => {
      const fixtures = insertFixtureRows(opened.database);

      expect(() =>
        opened.database
          .insert(outbox)
          .values({
            event: 'intake',
            receiptId: fixtures.receiptId,
            status: 'shipped',
            createdAt: FIXTURE_TIMESTAMP,
          })
          .run(),
      ).toThrow(/CHECK constraint failed/);
    });
  });
});

describe('unique constraints', () => {
  it('rejects a duplicate normalized project name', () => {
    withOpenedDatabase((opened) => {
      const fixtures = insertFixtureRows(opened.database);

      expect(() =>
        opened.database
          .insert(projects)
          .values({
            name: 'FIXTURE project ',
            normalizedName: FIXTURE_PROJECT_NAME.toLowerCase(),
            createdAt: FIXTURE_TIMESTAMP,
            createdBy: fixtures.userId,
          })
          .run(),
      ).toThrow(/UNIQUE constraint failed/);
    });
  });

  it('rejects a second outbox row for the same receipt and event', () => {
    withOpenedDatabase((opened) => {
      const fixtures = insertFixtureRows(opened.database);

      opened.database
        .insert(outbox)
        .values({ event: 'intake', receiptId: fixtures.receiptId, createdAt: FIXTURE_TIMESTAMP })
        .run();

      expect(() =>
        opened.database
          .insert(outbox)
          .values({ event: 'intake', receiptId: fixtures.receiptId, createdAt: FIXTURE_TIMESTAMP })
          .run(),
      ).toThrow(/UNIQUE constraint failed/);
    });
  });
});