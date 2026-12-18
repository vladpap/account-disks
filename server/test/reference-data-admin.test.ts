import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { changeLog, mediaTypes, projects } from '../src/db/schema.js';
import {
  recordIntakeCard,
  seedFixtureUser,
  seedProject,
  seededDiskTypeId,
} from './support/fixtures.js';
import { errorCodeOf } from './support/error-body.js';
import { ADMINISTRATOR_MEMBER, withHarness, type TestHarness } from './support/harness.js';

/**
 * Reference-data administration (issue #30): project renaming and
 * media-type add/rename, all administrator-only. Tests drive the HTTP
 * seam only — requests in, status codes and database state out.
 *
 * A project rename must cascade to every card of the project at once
 * (cards reference the project by id, so the cascade is the project row
 * update itself) and must write no change_log rows (glossary: «Журнал
 * изменений» covers cards only). Media types can be added and renamed but
 * never deleted: cards reference a type by id, so an obsolete row is
 * harmless (docs/data-model.md).
 */

/** A projects row as stored; tests assert the rename landed in the table. */
type ProjectRow = typeof projects.$inferSelect;

/**
 * Reads one project row back for direct database assertions.
 *
 * @param harness The harness whose database to query.
 * @param projectId The project id to look up.
 * @returns The stored row, or undefined when the project is gone.
 */
function readProjectRow(harness: TestHarness, projectId: number): ProjectRow | undefined {
  return harness.database.select().from(projects).where(eq(projects.id, projectId)).get();
}

/**
 * Reads the media-type rows back for direct database assertions.
 *
 * @param harness The harness whose database to query.
 * @returns Every media-type row, in id order.
 */
function readMediaTypeRows(harness: TestHarness): Array<typeof mediaTypes.$inferSelect> {
  return harness.database.select().from(mediaTypes).all();
}

describe('project rename (PATCH /api/projects/:id)', () => {
  it('applies the rename to every card of the project at once', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const projectId = seedProject(harness.database, 'Старое Название');
      const firstCardId = (await recordIntakeCard(harness, { projectId, quantity: 2 })).id;
      const secondCardId = (await recordIntakeCard(harness, { projectId, quantity: 2 })).id;

      const response = await harness.app.inject({
        method: 'PATCH',
        url: `/api/projects/${projectId}`,
        payload: { name: 'Новое Название' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ id: projectId, name: 'Новое Название' });

      // The project row carries the new display name and its normalized form.
      const projectRow = readProjectRow(harness, projectId);
      expect(projectRow?.name).toBe('Новое Название');
      expect(projectRow?.normalizedName).toBe('новое название');

      // The project list shows the new name; the card count is unchanged.
      const projectListResponse = await harness.app.inject({ method: 'GET', url: '/api/projects' });
      expect(projectListResponse.statusCode).toBe(200);
      const projectList = projectListResponse.json() as Array<{
        id: number;
        name: string;
        receiptsCount: number;
      }>;
      const listedProject = projectList.find((project) => project.id === projectId);
      expect(listedProject?.name).toBe('Новое Название');
      expect(listedProject?.receiptsCount).toBe(2);

      // Cards keep pointing at the same project id, so every card of the
      // project now resolves to the new name — the cascade needs no card
      // rewrite (receipts reference the project by project_id).
      const receiptsResponse = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts?projectId=${projectId}`,
      });
      expect(receiptsResponse.statusCode).toBe(200);
      const receiptsBody = receiptsResponse.json() as {
        receipts: Array<{ id: number; projectId: number }>;
      };
      expect(receiptsBody.receipts.map((receipt) => receipt.id).sort()).toEqual(
        [firstCardId, secondCardId].sort(),
      );
      expect(receiptsBody.receipts.every((receipt) => receipt.projectId === projectId)).toBe(true);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('writes no change_log rows for the rename', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const projectId = seedProject(harness.database, 'Проект');
      await recordIntakeCard(harness, { projectId, quantity: 2 });

      // The intake wrote its «created» row; the rename must add nothing and
      // change nothing (glossary: «Журнал изменений» covers cards only).
      const changeLogBefore = harness.database.select().from(changeLog).all();
      expect(changeLogBefore).toHaveLength(1);

      const response = await harness.app.inject({
        method: 'PATCH',
        url: `/api/projects/${projectId}`,
        payload: { name: 'Другое Название' },
      });

      expect(response.statusCode).toBe(200);
      expect(harness.database.select().from(changeLog).all()).toEqual(changeLogBefore);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('answers 403 for a participant', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const projectId = seedProject(harness.database, 'Проект');

      const response = await harness.app.inject({
        method: 'PATCH',
        url: `/api/projects/${projectId}`,
        payload: { name: 'Новое Название' },
      });

      expect(response.statusCode).toBe(403);
      expect(errorCodeOf(response)).toBe('forbidden');
      // The rejected request left the project untouched.
      expect(readProjectRow(harness, projectId)?.name).toBe('Проект');
    });
  });

  it('answers 401 for an unauthenticated request', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'PATCH',
        url: '/api/projects/1',
        payload: { name: 'Новое Название' },
      });

      expect(response.statusCode).toBe(401);
      expect(errorCodeOf(response)).toBe('unauthenticated');
    }, { member: null });
  });

  it('rejects a rename to another project name with 409', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const firstId = seedProject(harness.database, 'Альфа');
      seedProject(harness.database, 'Баллада');

      // The uniqueness check runs on the normalized name (decision #7): a
      // case- and whitespace-variant of the other project is the same name.
      const response = await harness.app.inject({
        method: 'PATCH',
        url: `/api/projects/${firstId}`,
        payload: { name: '  БАЛЛАДА  ' },
      });

      expect(response.statusCode).toBe(409);
      expect(errorCodeOf(response)).toBe('duplicate_project_name');
      // The rejected rename left the project untouched.
      expect(readProjectRow(harness, firstId)?.name).toBe('Альфа');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('accepts a rename to the project own normalized name', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const projectId = seedProject(harness.database, 'Альфа');

      // The exact current name is not a duplicate of itself.
      const exactSame = await harness.app.inject({
        method: 'PATCH',
        url: `/api/projects/${projectId}`,
        payload: { name: 'Альфа' },
      });
      expect(exactSame.statusCode).toBe(200);
      expect(exactSame.json()).toEqual({ id: projectId, name: 'Альфа' });

      // A case- and whitespace-variant normalizes to the same name and also
      // succeeds; the display name stores the trimmed input.
      const normalizedSame = await harness.app.inject({
        method: 'PATCH',
        url: `/api/projects/${projectId}`,
        payload: { name: '  АЛЬФА ' },
      });
      expect(normalizedSame.statusCode).toBe(200);
      expect((normalizedSame.json() as { name: string }).name).toBe('АЛЬФА');

      // Still exactly one project.
      expect(harness.database.select({ id: projects.id }).from(projects).all()).toHaveLength(1);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('answers 404 for an unknown project', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'PATCH',
        url: '/api/projects/999999',
        payload: { name: 'Новое Название' },
      });

      expect(response.statusCode).toBe(404);
      expect(errorCodeOf(response)).toBe('project_not_found');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects a blank project name with 400', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const projectId = seedProject(harness.database, 'Проект');

      const response = await harness.app.inject({
        method: 'PATCH',
        url: `/api/projects/${projectId}`,
        payload: { name: '   ' },
      });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
    }, { member: ADMINISTRATOR_MEMBER });
  });
});

describe('media-type administration (POST /api/media-types, PATCH /api/media-types/:id)', () => {
  it('lets an administrator add a media type', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/media-types',
        payload: { name: '  BD-носитель  ' },
      });

      expect(response.statusCode).toBe(201);
      const body = response.json() as { id: number; name: string };
      // Trimmed on store, case kept — «LTO-кассета»-style names are display
      // names, not keys.
      expect(body.name).toBe('BD-носитель');
      expect(Number.isInteger(body.id) && body.id > 0).toBe(true);

      // The new type appends to the reference list after the four seeded ones.
      const listResponse = await harness.app.inject({ method: 'GET', url: '/api/media-types' });
      const list = listResponse.json() as Array<{ id: number; name: string }>;
      expect(list).toHaveLength(5);
      expect(list[4]).toEqual({ id: body.id, name: 'BD-носитель' });

      const storedRow = readMediaTypeRows(harness).find((mediaType) => mediaType.id === body.id);
      expect(storedRow?.name).toBe('BD-носитель');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects a duplicate media type name with 409', async () => {
    await withHarness(async (harness) => {
      // Exact duplicate of a seeded type.
      const exact = await harness.app.inject({
        method: 'POST',
        url: '/api/media-types',
        payload: { name: 'DVD' },
      });
      expect(exact.statusCode).toBe(409);
      expect(errorCodeOf(exact)).toBe('duplicate_media_type_name');

      // Whitespace variant of a seeded type: normalization collapses it.
      const spaced = await harness.app.inject({
        method: 'POST',
        url: '/api/media-types',
        payload: { name: '  диск  ' },
      });
      expect(spaced.statusCode).toBe(409);
      expect(errorCodeOf(spaced)).toBe('duplicate_media_type_name');

      // Neither rejected add wrote a row.
      expect(readMediaTypeRows(harness)).toHaveLength(4);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects a blank media type name with 400', async () => {
    await withHarness(async (harness) => {
      const empty = await harness.app.inject({
        method: 'POST',
        url: '/api/media-types',
        payload: { name: '' },
      });
      expect(empty.statusCode).toBe(400);
      expect(errorCodeOf(empty)).toBe('validation_failed');

      const whitespace = await harness.app.inject({
        method: 'POST',
        url: '/api/media-types',
        payload: { name: '   ' },
      });
      expect(whitespace.statusCode).toBe(400);
      expect(errorCodeOf(whitespace)).toBe('validation_failed');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('lets an administrator rename a media type', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const diskTypeId = seededDiskTypeId(harness.database);
      const projectId = seedProject(harness.database, 'Проект');
      const cardId = (await recordIntakeCard(harness, { projectId, quantity: 2 })).id;

      const response = await harness.app.inject({
        method: 'PATCH',
        url: `/api/media-types/${diskTypeId}`,
        payload: { name: '  CD-диск  ' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ id: diskTypeId, name: 'CD-диск' });

      const storedRow = readMediaTypeRows(harness).find((mediaType) => mediaType.id === diskTypeId);
      expect(storedRow?.name).toBe('CD-диск');

      // The reference list shows the new name at the same id.
      const list = (await harness.app.inject({ method: 'GET', url: '/api/media-types' }))
        .json() as Array<{ id: number; name: string }>;
      expect(list.find((mediaType) => mediaType.id === diskTypeId)?.name).toBe('CD-диск');

      // Cards reference the type by id, so existing cards keep working and
      // report the type under its new name without any card rewrite.
      const cardResponse = await harness.app.inject({ method: 'GET', url: `/api/receipts/${cardId}` });
      expect(cardResponse.statusCode).toBe(200);
      expect((cardResponse.json() as { mediaTypeId: number }).mediaTypeId).toBe(diskTypeId);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects renaming a media type to an existing name with 409', async () => {
    await withHarness(async (harness) => {
      const diskTypeId = seededDiskTypeId(harness.database);

      const response = await harness.app.inject({
        method: 'PATCH',
        url: `/api/media-types/${diskTypeId}`,
        payload: { name: '  DVD ' },
      });

      expect(response.statusCode).toBe(409);
      expect(errorCodeOf(response)).toBe('duplicate_media_type_name');

      // The rejected rename left the entry untouched.
      const storedRow = readMediaTypeRows(harness).find((mediaType) => mediaType.id === diskTypeId);
      expect(storedRow?.name).toBe('диск');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('accepts renaming a media type to its own name', async () => {
    await withHarness(async (harness) => {
      const diskTypeId = seededDiskTypeId(harness.database);

      const response = await harness.app.inject({
        method: 'PATCH',
        url: `/api/media-types/${diskTypeId}`,
        payload: { name: '  диск  ' },
      });

      // The entry's own name is not a duplicate of itself.
      expect(response.statusCode).toBe(200);
      expect((response.json() as { name: string }).name).toBe('диск');
      expect(readMediaTypeRows(harness)).toHaveLength(4);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('answers 404 for an unknown media type', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'PATCH',
        url: '/api/media-types/999999',
        payload: { name: 'Новый тип' },
      });

      expect(response.statusCode).toBe(404);
      expect(errorCodeOf(response)).toBe('media_type_not_found');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('answers 403 for a participant on add and rename', async () => {
    await withHarness(async (harness) => {
      const diskTypeId = seededDiskTypeId(harness.database);

      const add = await harness.app.inject({
        method: 'POST',
        url: '/api/media-types',
        payload: { name: 'Новый тип' },
      });
      const rename = await harness.app.inject({
        method: 'PATCH',
        url: `/api/media-types/${diskTypeId}`,
        payload: { name: 'Новое имя' },
      });

      expect(add.statusCode).toBe(403);
      expect(errorCodeOf(add)).toBe('forbidden');
      expect(rename.statusCode).toBe(403);
      expect(errorCodeOf(rename)).toBe('forbidden');

      // The rejected requests changed nothing.
      expect(readMediaTypeRows(harness)).toHaveLength(4);
    });
  });

  it('answers 401 for an unauthenticated request on add and rename', async () => {
    await withHarness(async (harness) => {
      const diskTypeId = seededDiskTypeId(harness.database);

      const add = await harness.app.inject({
        method: 'POST',
        url: '/api/media-types',
        payload: { name: 'Новый тип' },
      });
      const rename = await harness.app.inject({
        method: 'PATCH',
        url: `/api/media-types/${diskTypeId}`,
        payload: { name: 'Новое имя' },
      });

      expect(add.statusCode).toBe(401);
      expect(errorCodeOf(add)).toBe('unauthenticated');
      expect(rename.statusCode).toBe(401);
      expect(errorCodeOf(rename)).toBe('unauthenticated');
    }, { member: null });
  });

  it('provides no delete operation for media types', async () => {
    await withHarness(async (harness) => {
      const diskTypeId = seededDiskTypeId(harness.database);

      const response = await harness.app.inject({
        method: 'DELETE',
        url: `/api/media-types/${diskTypeId}`,
      });

      // No DELETE route exists: the request falls through to the not-found
      // handler, and the reference row survives — cards reference a type by
      // id, so deletion is not provided (issue #30, docs/data-model.md).
      expect(response.statusCode).toBe(404);
      expect(errorCodeOf(response)).toBe('not_found');
      expect(readMediaTypeRows(harness)).toHaveLength(4);
    }, { member: ADMINISTRATOR_MEMBER });
  });
});