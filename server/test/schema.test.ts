import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { count, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client.js';
import { changeLog, mediaTypes, outbox, projects, receipts, users } from '../src/db/schema.js';
import {
  FIXTURE_PROJECT_NAME,
  FIXTURE_TIMESTAMP,
  insertFixtureRows,
} from './support/fixtures.js';
import { TEMPORARY_DIRECTORY_PREFIX, withOpenedDatabase } from './support/harness.js';

/**
 * Environment variables the first-administrator seed reads. Tests that set
 * them must restore the previous values so other tests stay unaffected.
 */
const ADMIN_ENVIRONMENT_VARIABLES = ['ADMIN_TELEGRAM_ID', 'ADMIN_FIRST_NAME'] as const;

/**
 * Runs `run` with the first-administrator environment variables set to the
 * given values (undefined removes the variable), then restores the previous
 * environment.
 */
function runWithAdministratorEnvironment(
  adminTelegramId: string | undefined,
  adminFirstName: string | undefined,
  run: () => void,
): void {
  const previousValues = ADMIN_ENVIRONMENT_VARIABLES.map(
    (name) => [name, process.env[name]] as const,
  );
  if (adminTelegramId === undefined) {
    delete process.env.ADMIN_TELEGRAM_ID;
  } else {
    process.env.ADMIN_TELEGRAM_ID = adminTelegramId;
  }
  if (adminFirstName === undefined) {
    delete process.env.ADMIN_FIRST_NAME;
  } else {
    process.env.ADMIN_FIRST_NAME = adminFirstName;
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
    runWithAdministratorEnvironment('47110002', 'Nika', () => {
      withOpenedDatabase(({ database }) => {
        const seededAdmin = database
          .select()
          .from(users)
          .where(eq(users.telegramUserId, 47110002))
          .get();

        expect(seededAdmin).toMatchObject({
          telegramUserId: 47110002,
          firstName: 'Nika',
          isAdmin: true,
        });
      });
    });
  });

  it('keeps the first-administrator seed idempotent across reopens', () => {
    const temporaryDirectory = mkdtempSync(path.join(tmpdir(), TEMPORARY_DIRECTORY_PREFIX));
    const databasePath = path.join(temporaryDirectory, 'test.db');
    try {
      runWithAdministratorEnvironment('47110002', undefined, () => {
        // First open creates the administrator; the second open re-runs the
        // seed against the existing user and must neither duplicate nor fail.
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
    } finally {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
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