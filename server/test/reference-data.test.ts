import { describe, expect, it } from 'vitest';
import type { AppDatabase } from '../src/db/client.js';
import { receipts, type ReceiptKind } from '../src/db/schema.js';
import { FIXTURE_TIMESTAMP, FIXTURE_USER_ID, seedFixtureUser, seedProject, seededDiskTypeId } from './support/fixtures.js';
import { ADMINISTRATOR_MEMBER, withHarness } from './support/harness.js';

/**
 * Read-only reference data (issue #39): the project list and the media-type
 * list that the mini app and the admin web CRM both read from.
 */

/** Defaults every test receipt starts from; tests override what they need. */
interface ReceiptSeed {
  kind?: ReceiptKind;
  projectId: number;
  photoPath?: string | null;
  deletedAt?: string | null;
  createdAt?: string;
}

/**
 * Inserts one receipt row with sensible defaults for the read tests.
 *
 * @param database The harness database to insert into.
 * @param seed The fields to vary; every other column takes its default.
 */
function seedReceipt(database: AppDatabase, seed: ReceiptSeed): void {
  const kind: ReceiptKind = seed.kind ?? 'intake';
  database
    .insert(receipts)
    .values({
      kind,
      mediaTypeId: seededDiskTypeId(database),
      quantity: 1,
      projectId: seed.projectId,
      naming: null,
      intakeDate: kind === 'own_media' ? null : '2026-12-01',
      intakeAuthorId: kind === 'own_media' ? null : FIXTURE_USER_ID,
      intakeNote: null,
      // «Свои носители» are born already handed over (decisions #6, #7).
      handoverDate: kind === 'own_media' ? '2026-12-01' : null,
      handoverAuthorId: null,
      handoverNote: null,
      photoPath: seed.photoPath === undefined ? null : seed.photoPath,
      createdAt: seed.createdAt ?? FIXTURE_TIMESTAMP,
      deletedAt: seed.deletedAt ?? null,
      deletedBy: null,
    })
    .run();
}

describe('reference data reads', () => {
  it('lists the seeded media types in seed order', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({ method: 'GET', url: '/api/media-types' });

      expect(response.statusCode).toBe(200);
      const body = response.json() as Array<{ id: number; name: string }>;
      expect(body.map((mediaType) => mediaType.name)).toEqual([
        'диск',
        'LTO-кассета',
        'HDCAM-кассета',
        'DVD',
      ]);
      // Ids come from the AUTOINCREMENT seed order; assert they are distinct
      // positive integers without pinning the exact values.
      expect(body.every((mediaType) => Number.isInteger(mediaType.id) && mediaType.id > 0)).toBe(true);
      expect(new Set(body.map((mediaType) => mediaType.id)).size).toBe(4);
    });
  });

  it('rejects an unauthenticated media-type read with 401', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({ method: 'GET', url: '/api/media-types' });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unauthenticated');
    }, { member: null });
  });

  it('lets an administrator read the reference lists', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      seedProject(harness.database, 'Проект');

      const mediaTypeResponse = await harness.app.inject({ method: 'GET', url: '/api/media-types' });
      const projectResponse = await harness.app.inject({ method: 'GET', url: '/api/projects' });

      expect(mediaTypeResponse.statusCode).toBe(200);
      expect(mediaTypeResponse.json()).toHaveLength(4);
      expect(projectResponse.statusCode).toBe(200);
      expect(projectResponse.json()).toHaveLength(1);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('lists projects with name, receipt count, and photo thumbnail', async () => {
    await withHarness(async (harness) => {
      const { database } = harness;
      seedFixtureUser(database);
      // Inserted out of alphabetical order to pin the response ordering.
      const baladaId = seedProject(database, 'Баллада');
      const alfaId = seedProject(database, 'Альфа');
      seedReceipt(database, {
        projectId: alfaId,
        photoPath: 'photos/2026-12/alfa.jpg',
        createdAt: '2026-12-01T10:00:00.000Z',
      });

      const response = await harness.app.inject({ method: 'GET', url: '/api/projects' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual([
        { id: alfaId, name: 'Альфа', receiptsCount: 1, photoPath: 'photos/2026-12/alfa.jpg' },
        { id: baladaId, name: 'Баллада', receiptsCount: 0, photoPath: null },
      ]);
    });
  });

  it('rejects an unauthenticated project read with 401', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({ method: 'GET', url: '/api/projects' });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unauthenticated');
    }, { member: null });
  });

  it('counts only non-deleted intake cards toward receiptsCount', async () => {
    await withHarness(async (harness) => {
      const { database } = harness;
      seedFixtureUser(database);
      const projectId = seedProject(database, 'Проект');
      seedReceipt(database, { projectId, photoPath: 'photos/2026-12/one.jpg' });
      seedReceipt(database, { projectId, photoPath: 'photos/2026-12/two.jpg', createdAt: '2026-12-02T10:00:00.000Z' });
      // Soft-deleted card: invisible to the count (decision #3).
      seedReceipt(database, {
        projectId,
        photoPath: 'photos/2026-12/gone.jpg',
        deletedAt: '2026-12-03T10:00:00.000Z',
      });
      // Own media are not «поступления» per the glossary.
      seedReceipt(database, {
        projectId,
        kind: 'own_media',
        photoPath: 'photos/2026-12/own.jpg',
        createdAt: '2026-12-04T10:00:00.000Z',
      });

      const response = await harness.app.inject({ method: 'GET', url: '/api/projects' });

      const body = response.json() as Array<{ name: string; receiptsCount: number }>;
      expect(body).toHaveLength(1);
      expect(body[0]!.receiptsCount).toBe(2);
    });
  });

  it('picks the newest non-deleted card photo as the thumbnail', async () => {
    await withHarness(async (harness) => {
      const { database } = harness;
      seedFixtureUser(database);
      const projectId = seedProject(database, 'Проект');
      seedReceipt(database, { projectId, photoPath: 'photos/2026-12/old.jpg', createdAt: '2026-12-01T10:00:00.000Z' });
      seedReceipt(database, { projectId, photoPath: 'photos/2026-12/new.jpg', createdAt: '2026-12-05T10:00:00.000Z' });
      // The newest card overall, but deleted — its photo must not be shown.
      seedReceipt(database, {
        projectId,
        photoPath: 'photos/2026-12/deleted.jpg',
        createdAt: '2026-12-06T10:00:00.000Z',
        deletedAt: '2026-12-07T10:00:00.000Z',
      });

      const response = await harness.app.inject({ method: 'GET', url: '/api/projects' });

      const body = response.json() as Array<{ photoPath: string | null }>;
      expect(body).toHaveLength(1);
      expect(body[0]!.photoPath).toBe('photos/2026-12/new.jpg');
    });
  });
});