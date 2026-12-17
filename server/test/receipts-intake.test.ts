import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { todayInMoscow } from '../src/domain/dates.js';
import type { ReceiptCard } from '../src/domain/receipts.js';
import { changeLog, outbox, projects, receipts } from '../src/db/schema.js';
import {
  MINIMAL_JPEG_BYTES,
  MINIMAL_PNG_BYTES,
  buildIntakeForm,
  seededDiskTypeId,
  seedFixtureUser,
  seedProject,
} from './support/fixtures.js';
import { TEST_MEMBER, withHarness, type TestHarness } from './support/harness.js';

/**
 * Receipt intake (issue #24): POST /api/receipts creates the card, the
 * change-log entry, and the outbox row in one transaction, creates a
 * missing project on the spot, and stores the photo under the month/uuid
 * rule. Expected dates come from the unit-pinned todayInMoscow; the value
 * itself is pinned by test/dates.test.ts against the system tz database.
 */

/**
 * Builds the intake form for a new project named `projectName`.
 *
 * @param harness The harness whose database supplies the media type id.
 * @param projectName The project name to submit (normalization is the
 *   server's job; tests submit messy variants on purpose).
 * @returns A FormData body with the default photo attached.
 */
function intakeFormForNewProject(harness: TestHarness, projectName: string): FormData {
  return buildIntakeForm({
    projectName,
    mediaTypeId: seededDiskTypeId(harness.database),
    quantity: 3,
  });
}

describe('receipt intake (POST /api/receipts)', () => {
  it('creates the card, project, change-log entry, and outbox row in one transaction', async () => {
    await withHarness(async (harness) => {
      const form = intakeFormForNewProject(harness, '  Ника Диджитал  ');
      form.append('naming', 'Диск А');
      form.append('intakeNote', 'привезли со съёмки');

      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(201);
      const card = response.json() as ReceiptCard;

      // The card body answers the client with the stored receipt.
      expect(card.id).toBeGreaterThan(0);
      expect(card.kind).toBe('intake');
      expect(card.quantity).toBe(3);
      expect(card.naming).toBe('Диск А');
      expect(card.intakeNote).toBe('привезли со съёмки');
      expect(card.intakeAuthorId).toBe(TEST_MEMBER.telegramUserId);
      expect(card.handoverDate).toBeNull();
      expect(card.handoverAuthorId).toBeNull();
      expect(card.handoverNote).toBeNull();
      expect(card.intakeDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(card.intakeDate).toBe(todayInMoscow());
      expect(card.photoPath).toMatch(/^photos\/\d{4}-\d{2}\/[0-9a-f-]{36}\.jpg$/);
      expect(card.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);

      // The project was created on the spot, trimmed and normalized.
      const projectRows = harness.database
        .select()
        .from(projects)
        .where(eq(projects.normalizedName, 'ника диджитал'))
        .all();
      expect(projectRows).toHaveLength(1);
      expect(projectRows[0]!.name).toBe('Ника Диджитал');
      expect(projectRows[0]!.createdBy).toBe(TEST_MEMBER.telegramUserId);
      expect(card.projectId).toBe(projectRows[0]!.id);

      // The receipt row matches the card body.
      const receiptRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, card.id))
        .all();
      expect(receiptRows).toHaveLength(1);
      expect(receiptRows[0]!.projectId).toBe(card.projectId);
      expect(receiptRows[0]!.intakeDate).toBe(card.intakeDate);
      expect(receiptRows[0]!.photoPath).toBe(card.photoPath);
      expect(receiptRows[0]!.intakeAuthorId).toBe(TEST_MEMBER.telegramUserId);
      expect(receiptRows[0]!.deletedAt).toBeNull();

      // Exactly one «created» journal entry, attributed to the member.
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, card.id))
        .all();
      expect(logRows).toHaveLength(1);
      expect(logRows[0]!.action).toBe('created');
      expect(logRows[0]!.authorId).toBe(TEST_MEMBER.telegramUserId);
      expect(logRows[0]!.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);

      // Exactly one pending «intake» outbox row.
      const outboxRows = harness.database
        .select()
        .from(outbox)
        .where(eq(outbox.receiptId, card.id))
        .all();
      expect(outboxRows).toHaveLength(1);
      expect(outboxRows[0]!.event).toBe('intake');
      expect(outboxRows[0]!.status).toBe('pending');
      expect(outboxRows[0]!.attempts).toBe(0);

      // The photo file exists on disk under the month/uuid rule.
      const photoFilePath = path.join(harness.photoDirectory, card.photoPath!);
      expect(existsSync(photoFilePath)).toBe(true);
      expect(readFileSync(photoFilePath)).toEqual(MINIMAL_JPEG_BYTES);
    });
  });

  it('rejects a project name that duplicates an existing project after normalization', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      seedProject(harness.database, 'Альфа');

      // «  АЛЬФА  » normalizes to «альфа», which already exists.
      const form = intakeFormForNewProject(harness, '  АЛЬФА  ');
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(409);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('duplicate_project_name');

      // One transaction: nothing partial was written.
      expect(harness.database.select().from(receipts).all()).toHaveLength(0);
      expect(harness.database.select().from(changeLog).all()).toHaveLength(0);
      expect(harness.database.select().from(outbox).all()).toHaveLength(0);
      expect(harness.database.select().from(projects).all()).toHaveLength(1);
    });
  });

  it('cleans up the photo file when the intake transaction is rejected', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      seedProject(harness.database, 'Альфа');

      const form = intakeFormForNewProject(harness, 'Альфа');
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(409);
      // The photo was written before the transaction, then rolled back.
      expect(listPhotoFiles(harness.photoDirectory)).toHaveLength(0);
    });
  });

  it('attaches the card to an existing project submitted by id', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const existingProjectId = seedProject(harness.database, 'Альфа');

      const form = buildIntakeForm({
        projectId: existingProjectId,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 2,
      });

      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(201);
      const card = response.json() as ReceiptCard;
      expect(card.projectId).toBe(existingProjectId);
      // No second project was created.
      expect(harness.database.select().from(projects).all()).toHaveLength(1);
    });
  });

  it('rejects an unknown projectId', async () => {
    await withHarness(async (harness) => {
      const form = buildIntakeForm({
        projectId: 999,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
      });

      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('project_not_found');
    });
  });

  it('rejects an unknown mediaTypeId', async () => {
    await withHarness(async (harness) => {
      const form = buildIntakeForm({
        projectName: 'Альфа',
        mediaTypeId: 999,
        quantity: 1,
      });

      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('media_type_not_found');
    });
  });

  it('rejects a quantity below 1', async () => {
    await withHarness(async (harness) => {
      const form = buildIntakeForm({
        projectName: 'Альфа',
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 0,
      });

      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('validation_failed');
    });
  });

  it('ignores a client-supplied kind and always creates an intake card', async () => {
    await withHarness(async (harness) => {
      const form = intakeFormForNewProject(harness, 'Альфа');
      form.append('kind', 'own_media');

      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(201);
      const card = response.json() as ReceiptCard;
      expect(card.kind).toBe('intake');
    });
  });

  it('stores empty or whitespace-only optional text fields as null', async () => {
    await withHarness(async (harness) => {
      const form = intakeFormForNewProject(harness, 'Альфа');
      form.append('naming', '');
      form.append('intakeNote', '   \t ');

      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(201);
      const card = response.json() as ReceiptCard;
      expect(card.naming).toBeNull();
      expect(card.intakeNote).toBeNull();
    });
  });

  it('rejects an intake without a photo', async () => {
    await withHarness(async (harness) => {
      const form = buildIntakeForm({
        projectName: 'Альфа',
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
        photo: null,
      });

      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('photo_required');
      expect(harness.database.select().from(receipts).all()).toHaveLength(0);
    });
  });

  it('rejects a photo larger than 10 MB', async () => {
    await withHarness(async (harness) => {
      const oversizedPhoto = Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        Buffer.alloc(10 * 1024 * 1024 + 1 - 4),
      ]);
      const form = buildIntakeForm({
        projectName: 'Альфа',
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
        photo: new Blob([oversizedPhoto], { type: 'image/jpeg' }),
      });

      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(413);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('photo_too_large');
      expect(harness.database.select().from(receipts).all()).toHaveLength(0);
      expect(listPhotoFiles(harness.photoDirectory)).toHaveLength(0);
    });
  });

  it('rejects a photo that is neither jpeg nor png', async () => {
    await withHarness(async (harness) => {
      // A GIF signature, even though the part claims to be a jpeg.
      const form = buildIntakeForm({
        projectName: 'Альфа',
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
        photo: new Blob([Buffer.from('GIF89a....')], { type: 'image/jpeg' }),
      });

      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('photo_unsupported_type');
      expect(harness.database.select().from(receipts).all()).toHaveLength(0);
    });
  });

  it('stores a png photo under a .png extension', async () => {
    await withHarness(async (harness) => {
      const form = buildIntakeForm({
        projectName: 'Альфа',
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
        photo: new Blob([MINIMAL_PNG_BYTES], { type: 'image/png' }),
      });

      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });

      expect(response.statusCode).toBe(201);
      const card = response.json() as ReceiptCard;
      expect(card.photoPath).toMatch(/^photos\/\d{4}-\d{2}\/[0-9a-f-]{36}\.png$/);
      const photoFilePath = path.join(harness.photoDirectory, card.photoPath!);
      expect(readFileSync(photoFilePath)).toEqual(MINIMAL_PNG_BYTES);
    });
  });

  it('rejects an unauthenticated intake with 401', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: {},
      });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unauthenticated');
    }, { member: null });
  });

  it('rejects a non-multipart intake request', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ projectName: 'Альфа', quantity: 1 }),
      });

      expect(response.statusCode).toBe(415);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unsupported_media_type');
    });
  });

  it('rejects a form that references a project twice or not at all', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const existingProjectId = seedProject(harness.database, 'Альфа');

      const bothForm = buildIntakeForm({
        projectId: existingProjectId,
        projectName: 'Бета',
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
      });
      const bothResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: bothForm,
      });
      expect(bothResponse.statusCode).toBe(400);
      expect((bothResponse.json() as { error: { code: string } }).error.code).toBe('validation_failed');

      const neitherForm = buildIntakeForm({
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
      });
      const neitherResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: neitherForm,
      });
      expect(neitherResponse.statusCode).toBe(400);
      expect((neitherResponse.json() as { error: { code: string } }).error.code).toBe('validation_failed');
    });
  });
});

/**
 * Lists every file under a storage root, recursively, as paths relative to
 * the root; used to assert the photo tree is empty after a rollback.
 *
 * @param root The storage root to walk.
 * @returns Relative file paths found under the root.
 */
function listPhotoFiles(root: string): string[] {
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