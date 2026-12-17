import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { ChangeLogEntry } from '../src/domain/change-log.js';
import { todayInMoscow } from '../src/domain/dates.js';
import { MAX_PHOTO_BYTES, savePhotoFile } from '../src/domain/photos.js';
import type { ReceiptCard } from '../src/domain/receipts.js';
import { changeLog, receipts, users } from '../src/db/schema.js';
import {
  FIXTURE_TIMESTAMP,
  FIXTURE_USER_ID,
  MINIMAL_JPEG_BYTES,
  MINIMAL_PNG_BYTES,
  buildIntakeForm,
  buildOwnMediaForm,
  listFilesUnder,
  seedFixtureUser,
  seedProject,
  seededDiskTypeId,
} from './support/fixtures.js';
import { ADMINISTRATOR_MEMBER, withHarness, type TestHarness } from './support/harness.js';

/**
 * Administrator photo replacement (issue #32, spec #17 «Фото»):
 * POST /api/receipts/:id/photo stores a new photo under the same
 * month/uuid rule — the month folder is the CURRENT month at replacement
 * time — updates the card's photoPath, and records a «photo_replaced»
 * change-log entry (field «photo», «было → стало» paths) in one
 * transaction. The old file is removed from disk after the commit; a
 * failed transaction removes the freshly written file instead.
 * Administrators only (403 for participants); missing and deleted cards
 * answer 404 "receipt_not_found"; a card without a photo (own media may
 * have none) gets one, with oldValue null.
 */

/**
 * Builds a multipart body carrying only the replacement photo.
 *
 * @param photo The photo blob to attach.
 * @param filename The part's file name.
 * @returns A FormData body ready for app.inject.
 */
function buildPhotoReplacementForm(photo: Blob, filename: string): FormData {
  const form = new FormData();
  form.append('photo', photo, filename);
  return form;
}

/**
 * Creates an intake card with the default minimal-jpeg photo through the
 * public API.
 *
 * @param harness The harness to create the card in.
 * @param projectName Name of the project the card is created for.
 * @returns The created card body.
 * @throws Fails the test when the intake itself is rejected.
 */
async function createIntakeCardWithPhoto(harness: TestHarness, projectName: string): Promise<ReceiptCard> {
  const form = buildIntakeForm({
    projectName,
    mediaTypeId: seededDiskTypeId(harness.database),
    quantity: 3,
  });
  const response = await harness.app.inject({
    method: 'POST',
    url: '/api/receipts',
    payload: form,
  });
  expect(response.statusCode).toBe(201);
  return response.json() as ReceiptCard;
}

/**
 * Plants a card directly in the database with the given photo path and
 * writes the photo file to disk, so a test can pin a state the API alone
 * cannot produce (e.g. a photo stored under an older month folder). The
 * card is attributed to the fixture user, not to the substituted member.
 *
 * @param harness The harness to plant the card in.
 * @param photoRelativePath The relative path the photo file is stored under.
 * @param photoBytes The photo file bytes to write.
 * @returns The planted card's id.
 */
function plantCardWithPhotoFile(harness: TestHarness, photoRelativePath: string, photoBytes: Buffer): number {
  seedFixtureUser(harness.database);
  const projectId = seedProject(harness.database, 'Альфа');
  savePhotoFile(harness.photoDirectory, photoRelativePath, photoBytes);
  harness.database
    .insert(receipts)
    .values({
      kind: 'intake',
      mediaTypeId: seededDiskTypeId(harness.database),
      quantity: 3,
      projectId,
      naming: null,
      intakeDate: todayInMoscow(),
      intakeAuthorId: FIXTURE_USER_ID,
      intakeNote: null,
      handoverDate: null,
      handoverAuthorId: null,
      handoverNote: null,
      photoPath: photoRelativePath,
      createdAt: FIXTURE_TIMESTAMP,
      deletedAt: null,
      deletedBy: null,
    })
    .run();
  const planted = harness.database
    .select({ id: receipts.id })
    .from(receipts)
    .where(eq(receipts.projectId, projectId))
    .get()!;
  return planted.id;
}

/**
 * Reads the «photo_replaced» entry of a card's history through the public
 * log endpoint.
 *
 * @param harness The harness to query.
 * @param receiptId The card whose history to read.
 * @returns The photo_replaced entry.
 * @throws Fails the test when the entry is absent (the log endpoint itself
 *   must succeed for the entry to be checked at all).
 */
async function readPhotoReplacementLogEntry(harness: TestHarness, receiptId: number): Promise<ChangeLogEntry> {
  const response = await harness.app.inject({
    method: 'GET',
    url: `/api/receipts/${receiptId}/log`,
  });
  expect(response.statusCode).toBe(200);
  const entries = response.json() as ChangeLogEntry[];
  const photoEntries = entries.filter((entry) => entry.action === 'photo_replaced');
  expect(photoEntries).toHaveLength(1);
  return photoEntries[0]!;
}

describe('receipt photo replacement (POST /api/receipts/:id/photo)', () => {
  it('replaces the photo: new file under the current month, old file gone, card and log updated', async () => {
    await withHarness(async (harness) => {
      const card = await createIntakeCardWithPhoto(harness, 'Альфа');
      const oldPhotoPath = card.photoPath!;
      const oldPhotoAbsolute = path.join(harness.photoDirectory, oldPhotoPath);
      expect(existsSync(oldPhotoAbsolute)).toBe(true);

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/photo`,
        payload: buildPhotoReplacementForm(new Blob([MINIMAL_PNG_BYTES], { type: 'image/png' }), 'photo.png'),
      });

      expect(response.statusCode).toBe(200);
      const replacedCard = response.json() as ReceiptCard;

      // The new path follows the month/uuid rule; the month folder is the
      // CURRENT month at replacement time (issue #32 decision).
      const newPhotoPath = replacedCard.photoPath!;
      expect(newPhotoPath).toMatch(/^photos\/\d{4}-\d{2}\/[0-9a-f-]{36}\.png$/);
      expect(newPhotoPath.startsWith(`photos/${todayInMoscow().slice(0, 7)}/`)).toBe(true);
      expect(newPhotoPath).not.toBe(oldPhotoPath);

      // Only the card's photo changed; everything else is untouched.
      expect(replacedCard.id).toBe(card.id);
      expect(replacedCard.kind).toBe(card.kind);
      expect(replacedCard.quantity).toBe(card.quantity);
      expect(replacedCard.intakeDate).toBe(card.intakeDate);

      // The new file is on disk and the old one is gone; the photo tree
      // holds exactly the new file.
      expect(existsSync(path.join(harness.photoDirectory, newPhotoPath))).toBe(true);
      expect(existsSync(oldPhotoAbsolute)).toBe(false);
      expect(listFilesUnder(harness.photoDirectory)).toEqual([newPhotoPath]);

      // The stored row matches the response.
      const receiptRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, card.id))
        .all();
      expect(receiptRows[0]!.photoPath).toBe(newPhotoPath);

      // The change log shows «photo_replaced» with field «photo» and the
      // «было → стало» relative paths, attributed to the administrator.
      const logEntry = await readPhotoReplacementLogEntry(harness, card.id);
      expect(logEntry.field).toBe('photo');
      expect(logEntry.oldValue).toBe(oldPhotoPath);
      expect(logEntry.newValue).toBe(newPhotoPath);
      expect(logEntry.authorId).toBe(ADMINISTRATOR_MEMBER.telegramUserId);
      expect(logEntry.receiptId).toBe(card.id);
      expect(logEntry.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('files the new photo under the replacement month, not the card photo\'s older month', async () => {
    await withHarness(async (harness) => {
      // A photo stored long ago, under a month folder no rule of today's
      // intake could produce.
      const oldPhotoPath = 'photos/2020-01/old-photo.jpg';
      const receiptId = plantCardWithPhotoFile(harness, oldPhotoPath, MINIMAL_JPEG_BYTES);

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${receiptId}/photo`,
        payload: buildPhotoReplacementForm(new Blob([MINIMAL_PNG_BYTES], { type: 'image/png' }), 'photo.png'),
      });

      expect(response.statusCode).toBe(200);
      const replacedCard = response.json() as ReceiptCard;
      const newPhotoPath = replacedCard.photoPath!;
      expect(newPhotoPath.startsWith(`photos/${todayInMoscow().slice(0, 7)}/`)).toBe(true);
      expect(listFilesUnder(harness.photoDirectory)).toEqual([newPhotoPath]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects a photo larger than 10 MB and leaves the card and its files untouched', async () => {
    await withHarness(async (harness) => {
      const card = await createIntakeCardWithPhoto(harness, 'Альфа');
      const oversizedPhoto = Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        Buffer.alloc(MAX_PHOTO_BYTES + 1 - 4),
      ]);

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/photo`,
        payload: buildPhotoReplacementForm(new Blob([oversizedPhoto], { type: 'image/jpeg' }), 'photo.jpg'),
      });

      expect(response.statusCode).toBe(413);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('photo_too_large');

      // The rejected attempt wrote nothing: the old photo is still the
      // card's photo, its file is untouched, and no log entry appeared.
      const receiptRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, card.id))
        .all();
      expect(receiptRows[0]!.photoPath).toBe(card.photoPath);
      expect(listFilesUnder(harness.photoDirectory)).toEqual([card.photoPath]);
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, card.id))
        .all();
      expect(logRows.filter((row) => row.action === 'photo_replaced')).toHaveLength(0);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects a photo that is neither jpeg nor png and leaves the card untouched', async () => {
    await withHarness(async (harness) => {
      const card = await createIntakeCardWithPhoto(harness, 'Альфа');
      // A GIF signature, even though the part claims to be a jpeg.
      const gifBytes = Buffer.from('GIF89a not a jpeg or a png');

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/photo`,
        payload: buildPhotoReplacementForm(new Blob([gifBytes], { type: 'image/jpeg' }), 'photo.jpg'),
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('photo_unsupported_type');

      const receiptRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, card.id))
        .all();
      expect(receiptRows[0]!.photoPath).toBe(card.photoPath);
      expect(listFilesUnder(harness.photoDirectory)).toEqual([card.photoPath]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects a replacement without a photo part', async () => {
    await withHarness(async (harness) => {
      const card = await createIntakeCardWithPhoto(harness, 'Альфа');
      const form = new FormData();
      form.append('note', 'no photo here');

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/photo`,
        payload: form,
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('photo_required');
      expect(listFilesUnder(harness.photoDirectory)).toEqual([card.photoPath]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('refuses a participant with 403 forbidden', async () => {
    await withHarness(async (harness) => {
      // The default harness member is a participant; the card is created
      // by that participant.
      const card = await createIntakeCardWithPhoto(harness, 'Альфа');

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/photo`,
        payload: buildPhotoReplacementForm(new Blob([MINIMAL_PNG_BYTES], { type: 'image/png' }), 'photo.png'),
      });

      expect(response.statusCode).toBe(403);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('forbidden');

      // The refusal changed nothing: card, files, and log are untouched.
      const receiptRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, card.id))
        .all();
      expect(receiptRows[0]!.photoPath).toBe(card.photoPath);
      expect(listFilesUnder(harness.photoDirectory)).toEqual([card.photoPath]);
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, card.id))
        .all();
      expect(logRows.filter((row) => row.action === 'photo_replaced')).toHaveLength(0);
    });
  });

  it('refuses an unauthenticated request with 401', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/1/photo',
        payload: buildPhotoReplacementForm(new Blob([MINIMAL_PNG_BYTES], { type: 'image/png' }), 'photo.png'),
      });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unauthenticated');
    }, { member: null });
  });

  it('answers 404 receipt_not_found for an unknown card and leaves no orphan file', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/999/photo',
        payload: buildPhotoReplacementForm(new Blob([MINIMAL_PNG_BYTES], { type: 'image/png' }), 'photo.png'),
      });

      expect(response.statusCode).toBe(404);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('receipt_not_found');

      // The file written before the transaction was rolled back: the
      // rejected replacement leaves no orphan behind.
      expect(listFilesUnder(harness.photoDirectory)).toHaveLength(0);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('refuses a softly deleted card with 404 receipt_not_found', async () => {
    await withHarness(async (harness) => {
      const card = await createIntakeCardWithPhoto(harness, 'Альфа');

      // Soft-delete the card the way the read tests do (decision #3); a
      // deleted card is out of the registry, so it accepts no replacement.
      harness.database
        .update(receipts)
        .set({ deletedAt: FIXTURE_TIMESTAMP, deletedBy: ADMINISTRATOR_MEMBER.telegramUserId })
        .where(eq(receipts.id, card.id))
        .run();

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/photo`,
        payload: buildPhotoReplacementForm(new Blob([MINIMAL_PNG_BYTES], { type: 'image/png' }), 'photo.png'),
      });

      expect(response.statusCode).toBe(404);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('receipt_not_found');

      // Nothing changed: the old photo is still referenced and on disk,
      // the rolled-back replacement left no new file.
      const receiptRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, card.id))
        .all();
      expect(receiptRows[0]!.photoPath).toBe(card.photoPath);
      expect(listFilesUnder(harness.photoDirectory)).toEqual([card.photoPath]);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('gives a photo to a card without one, with oldValue null in the log', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const existingProjectId = seedProject(harness.database, 'Альфа');

      // Own media is born without a photo when the form carries none.
      const form = buildOwnMediaForm({
        projectId: existingProjectId,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
        photo: null,
      });
      const createResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });
      expect(createResponse.statusCode).toBe(201);
      const card = createResponse.json() as ReceiptCard;
      expect(card.photoPath).toBeNull();

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/photo`,
        payload: buildPhotoReplacementForm(new Blob([MINIMAL_PNG_BYTES], { type: 'image/png' }), 'photo.png'),
      });

      expect(response.statusCode).toBe(200);
      const replacedCard = response.json() as ReceiptCard;
      expect(replacedCard.photoPath).toMatch(/^photos\/\d{4}-\d{2}\/[0-9a-f-]{36}\.png$/);
      expect(existsSync(path.join(harness.photoDirectory, replacedCard.photoPath!))).toBe(true);

      const logEntry = await readPhotoReplacementLogEntry(harness, card.id);
      expect(logEntry.oldValue).toBeNull();
      expect(logEntry.newValue).toBe(replacedCard.photoPath);
      expect(logEntry.field).toBe('photo');
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('removes the freshly written file when the transaction fails after the update', async () => {
    await withHarness(async (harness) => {
      const oldPhotoPath = 'photos/2026-12/old-photo.jpg';
      const receiptId = plantCardWithPhotoFile(harness, oldPhotoPath, MINIMAL_JPEG_BYTES);

      // The planted card is attributed to the fixture user, so the
      // administrator's user row is unreferenced and can be removed; with
      // it gone, the change-log insert of the replacement fails its foreign
      // key and the whole transaction rolls back — the observable way to
      // force a mid-transaction failure at the HTTP seam.
      harness.database
        .delete(users)
        .where(eq(users.telegramUserId, ADMINISTRATOR_MEMBER.telegramUserId))
        .run();

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${receiptId}/photo`,
        payload: buildPhotoReplacementForm(new Blob([MINIMAL_PNG_BYTES], { type: 'image/png' }), 'photo.png'),
      });

      expect(response.statusCode).toBe(500);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('internal_error');

      // The rollback removed the new file and left the old state intact.
      expect(listFilesUnder(harness.photoDirectory)).toEqual([oldPhotoPath]);
      const receiptRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, receiptId))
        .all();
      expect(receiptRows[0]!.photoPath).toBe(oldPhotoPath);
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, receiptId))
        .all();
      expect(logRows.filter((row) => row.action === 'photo_replaced')).toHaveLength(0);
    }, { member: ADMINISTRATOR_MEMBER });
  });
});