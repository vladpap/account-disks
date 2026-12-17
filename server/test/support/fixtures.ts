import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/client.js';
import { mediaTypes, projects, receipts, users } from '../../src/db/schema.js';

/**
 * Shared row fixtures for schema and domain tests: one valid set of rows
 * covering every table a constraint-violation or workflow test needs, plus
 * the individual seed helpers tests compose richer scenarios from. Every
 * test runs on its own database, so ids stay predictable.
 */

/** Telegram user id used by every fixture row; unique per test database. */
export const FIXTURE_USER_ID = 47110003;

/** Name of the fixture project; normalised form is its lowercase. */
export const FIXTURE_PROJECT_NAME = 'Fixture Project';

/** Fixed UTC timestamp for fixture rows; keeps tests independent of the clock. */
export const FIXTURE_TIMESTAMP = '2026-12-17T00:00:00.000Z';

/**
 * Inserts the shared fixture user that fixture rows attribute to.
 *
 * @param database The database to insert into.
 */
export function seedFixtureUser(database: AppDatabase): void {
  database
    .insert(users)
    .values({
      telegramUserId: FIXTURE_USER_ID,
      firstName: 'Fixture User',
      isAdmin: false,
      createdAt: FIXTURE_TIMESTAMP,
    })
    .run();
}

/**
 * Inserts a project owned by the fixture user and returns its id.
 *
 * @param database The database to insert into.
 * @param name Display name of the project; the normalised form is its
 *   lowercase (decision #7).
 * @returns The new project id.
 */
export function seedProject(database: AppDatabase, name: string): number {
  database
    .insert(projects)
    .values({
      name,
      normalizedName: name.toLowerCase(),
      createdAt: FIXTURE_TIMESTAMP,
      createdBy: FIXTURE_USER_ID,
    })
    .run();
  const row = database
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.normalizedName, name.toLowerCase()))
    .get()!;
  return row.id;
}

/**
 * Returns the id of the seeded media type «диск».
 *
 * @param database The database to query.
 * @returns The primary key of the seeded «диск» row.
 * @throws If the seeded media type is missing (the seed migration did not
 *   run), so tests fail loudly instead of inserting orphan rows.
 */
export function seededDiskTypeId(database: AppDatabase): number {
  const seededDisk = database
    .select({ id: mediaTypes.id })
    .from(mediaTypes)
    .where(eq(mediaTypes.name, 'диск'))
    .get();
  if (seededDisk === undefined) {
    throw new Error('Seeded media type «диск» is missing; the seed migration did not run');
  }
  return seededDisk.id;
}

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
 * type «диск».
 *
 * @param database The opened database to insert into.
 * @returns The ids of the inserted rows.
 * @throws If the seeded media type «диск» is missing (see seededDiskTypeId).
 */
export function insertFixtureRows(database: AppDatabase): FixtureRows {
  seedFixtureUser(database);
  const projectId = seedProject(database, FIXTURE_PROJECT_NAME);
  const mediaTypeId = seededDiskTypeId(database);

  database
    .insert(receipts)
    .values({
      kind: 'intake',
      mediaTypeId,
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

  return { userId: FIXTURE_USER_ID, projectId, mediaTypeId, receiptId };
}