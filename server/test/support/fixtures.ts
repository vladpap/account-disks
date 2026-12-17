import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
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

/**
 * Minimal bytes with a valid JPEG file signature. The server validates the
 * signature (docs/data-model.md), not the image content, so a signature-
 * prefixed buffer is a legitimate test photo.
 */
export const MINIMAL_JPEG_BYTES = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]),
  Buffer.from('minimal jpeg payload'),
]);

/** Minimal bytes with a valid PNG file signature. */
export const MINIMAL_PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('minimal png payload'),
]);

/** Options for the shared intake form builder. */
export interface IntakeFormOptions {
  /** New project name; mutually exclusive with projectId. */
  projectName?: string;
  /** Existing project id; mutually exclusive with projectName. */
  projectId?: number;
  /** Media type id from the reference list; required. */
  mediaTypeId: number;
  /** Batch size; required. */
  quantity: number;
  /**
   * Photo blob to attach; defaults to a minimal jpeg. Pass null to omit the
   * photo part entirely (the "photo required" case).
   */
  photo?: Blob | null;
  /** Extra form fields, e.g. naming, intakeNote, or probe fields. */
  extraFields?: Record<string, string>;
}

/**
 * Appends the photo part to a multipart form body.
 *
 * `undefined` means "use the default minimal jpeg"; `null` means "omit the
 * photo part entirely". Used by both the intake and the own-media form
 * builders so the photo semantics live in one place.
 *
 * @param form The form body to append to.
 * @param photo The photo choice from the caller.
 */
function appendPhotoPart(form: FormData, photo: Blob | null | undefined): void {
  const photoToAttach =
    photo === undefined ? new Blob([MINIMAL_JPEG_BYTES], { type: 'image/jpeg' }) : photo;
  if (photoToAttach !== null) {
    form.append('photo', photoToAttach, 'photo.jpg');
  }
}

/**
 * Builds a multipart intake form body for the receipt routes.
 *
 * @param options The form fields and optional photo.
 * @returns A FormData body ready for app.inject.
 */
export function buildIntakeForm(options: IntakeFormOptions): FormData {
  const form = new FormData();
  if (options.projectName !== undefined) {
    form.append('projectName', options.projectName);
  }
  if (options.projectId !== undefined) {
    form.append('projectId', String(options.projectId));
  }
  form.append('mediaTypeId', String(options.mediaTypeId));
  form.append('quantity', String(options.quantity));
  appendPhotoPart(form, options.photo);
  for (const [fieldName, value] of Object.entries(options.extraFields ?? {})) {
    form.append(fieldName, value);
  }
  return form;
}

/** Options for the shared own-media form builder. */
export interface OwnMediaFormOptions {
  /**
   * Existing project id; own media picks from existing projects only and
   * never creates one on the spot (issue #25).
   */
  projectId: number;
  /** Media type id from the reference list; required. */
  mediaTypeId: number;
  /** Batch size; required. */
  quantity: number;
  /**
   * Photo blob to attach; defaults to a minimal jpeg. Pass null to omit the
   * photo part entirely (the photo is optional for own media).
   */
  photo?: Blob | null;
  /** Extra form fields, e.g. handoverNote, naming, or probe fields. */
  extraFields?: Record<string, string>;
}

/**
 * Builds a multipart own-media («свои носители») form body for the receipt
 * routes.
 *
 * @param options The form fields and optional photo.
 * @returns A FormData body ready for app.inject.
 */
export function buildOwnMediaForm(options: OwnMediaFormOptions): FormData {
  const form = new FormData();
  form.append('projectId', String(options.projectId));
  form.append('mediaTypeId', String(options.mediaTypeId));
  form.append('quantity', String(options.quantity));
  appendPhotoPart(form, options.photo);
  for (const [fieldName, value] of Object.entries(options.extraFields ?? {})) {
    form.append(fieldName, value);
  }
  return form;
}

/**
 * Lists every file under a storage root, recursively, as paths relative to
 * the root; used to assert the photo tree is empty after a rollback.
 *
 * @param root The storage root to walk.
 * @returns Relative file paths found under the root; empty when the root
 *   does not exist yet.
 */
export function listFilesUnder(root: string): string[] {
  if (!existsSync(root)) {
    return [];
  }
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(entryPath);
      } else {
        found.push(path.relative(root, entryPath));
      }
    }
  };
  walk(root);
  return found;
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