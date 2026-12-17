import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/client.js';
import { mediaTypes, projects, receipts, users } from '../../src/db/schema.js';

/**
 * Shared row fixtures for schema and domain tests: one valid set of rows
 * covering every table a constraint-violation or workflow test needs, so
 * each test starts from known, predictable data.
 */

/** Telegram user id used by every fixture row; unique per test database. */
export const FIXTURE_USER_ID = 47110003;

/** Name of the fixture project; normalised form is its lowercase. */
export const FIXTURE_PROJECT_NAME = 'Fixture Project';

/** Fixed UTC timestamp for fixture rows; keeps tests independent of the clock. */
export const FIXTURE_TIMESTAMP = '2026-12-17T00:00:00.000Z';

/** Ids of the rows insertFixtureRows places in the database. */
export interface FixtureRows {
  /** Telegram user id of the fixture user. */
  userId: number;
  /** Primary key of the fixture project. */
  projectId: number;
  /** Primary key of the seeded media type «диск». */
  mediaTypeId: number;
  /** Primary key of the fixture intake receipt. */
  receiptId: number;
}

/**
 * Inserts one valid set of rows covering every table a constraint violation
 * test needs: a user, a project, and an intake receipt of the seeded media
 * type «диск». Every test runs on its own database, so ids stay predictable.
 *
 * @param database The opened database to insert into.
 * @returns The ids of the inserted rows.
 * @throws If the seeded media type «диск» is missing (the seed migration
 *   did not run).
 */
export function insertFixtureRows(database: AppDatabase): FixtureRows {
  database
    .insert(users)
    .values({
      telegramUserId: FIXTURE_USER_ID,
      firstName: 'Fixture User',
      isAdmin: false,
      createdAt: FIXTURE_TIMESTAMP,
    })
    .run();

  database
    .insert(projects)
    .values({
      name: FIXTURE_PROJECT_NAME,
      normalizedName: FIXTURE_PROJECT_NAME.toLowerCase(),
      createdAt: FIXTURE_TIMESTAMP,
      createdBy: FIXTURE_USER_ID,
    })
    .run();

  const projectId = database
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.normalizedName, FIXTURE_PROJECT_NAME.toLowerCase()))
    .get()!.id;

  const seededDisk = database
    .select({ id: mediaTypes.id })
    .from(mediaTypes)
    .where(eq(mediaTypes.name, 'диск'))
    .get();
  if (seededDisk === undefined) {
    throw new Error('Seeded media type «диск» is missing; the seed migration did not run');
  }

  database
    .insert(receipts)
    .values({
      kind: 'intake',
      mediaTypeId: seededDisk.id,
      quantity: 3,
      projectId,
      naming: null,
      intakeDate: '2026-12-17',
      intakeAuthorId: FIXTURE_USER_ID,
      intakeNote: null,
      handoverDate: null,
      handoverAuthorId: null,
      handoverNote: null,
      photoPath: 'photos/2026-12/fixture.jpg',
      createdAt: FIXTURE_TIMESTAMP,
      deletedAt: null,
      deletedBy: null,
    })
    .run();

  const receiptId = database
    .select({ id: receipts.id })
    .from(receipts)
    .where(eq(receipts.projectId, projectId))
    .get()!.id;

  return { userId: FIXTURE_USER_ID, projectId, mediaTypeId: seededDisk.id, receiptId };
}
