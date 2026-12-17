import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { todayInMoscow } from '../src/domain/dates.js';
import type { ReceiptCard } from '../src/domain/receipts.js';
import { changeLog, outbox, projects, receipts } from '../src/db/schema.js';
import {
  listFilesUnder,
  MINIMAL_JPEG_BYTES,
  buildOwnMediaForm,
  seededDiskTypeId,
  seedFixtureUser,
  seedProject,
} from './support/fixtures.js';
import { TEST_MEMBER, withHarness } from './support/harness.js';

/**
 * Own media («свои носители», issue #25): POST /api/receipts/own-media
 * creates a card that is born already handed over — handover date is
 * «сегодня» in Europe/Moscow, author is the authenticated member, the
 * handover note is free text. The project must already exist (no creation
 * on the spot), naming is never filled, and the photo is optional. The
 * card, the «created» change-log entry, and the «own_media_handed_over»
 * outbox row share one transaction.
 */

describe('own media (POST /api/receipts/own-media)', () => {
  it('creates a card born handed over, with the note and no photo', async () => {
    await withHarness(async (harness) => {
      // seedProject attributes the project to the fixture user, so the
      // fixture user must exist first (the same order the intake tests use).
      seedFixtureUser(harness.database);
      const existingProjectId = seedProject(harness.database, 'Альфа');

      const form = buildOwnMediaForm({
        projectId: existingProjectId,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 2,
        // The photo is optional for own media; this card is created without one.
        photo: null,
        extraFields: { handoverNote: 'свой запас, отдали напрямую' },
      });
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });

      expect(response.statusCode).toBe(201);
      const card = response.json() as ReceiptCard;

      // The card is born «отдан заказчику»: the handover half is stamped by
      // the server, the intake half stays empty (docs/data-model.md).
      expect(card.kind).toBe('own_media');
      expect(card.handoverDate).toBe(todayInMoscow());
      expect(card.handoverAuthorId).toBe(TEST_MEMBER.telegramUserId);
      expect(card.handoverNote).toBe('свой запас, отдали напрямую');
      expect(card.intakeDate).toBeNull();
      expect(card.intakeAuthorId).toBeNull();
      expect(card.intakeNote).toBeNull();
      // Naming is never filled for own media (issue #25).
      expect(card.naming).toBeNull();
      // The photo was optional and none was sent.
      expect(card.photoPath).toBeNull();
      expect(card.quantity).toBe(2);
      expect(card.projectId).toBe(existingProjectId);

      // The stored row matches the card body.
      const receiptRows = harness.database
        .select()
        .from(receipts)
        .where(eq(receipts.id, card.id))
        .all();
      expect(receiptRows).toHaveLength(1);
      expect(receiptRows[0]!.kind).toBe('own_media');
      expect(receiptRows[0]!.handoverDate).toBe(card.handoverDate);
      expect(receiptRows[0]!.handoverAuthorId).toBe(TEST_MEMBER.telegramUserId);
      expect(receiptRows[0]!.intakeDate).toBeNull();
      expect(receiptRows[0]!.naming).toBeNull();

      // Exactly one «created» change-log entry, attributed to the member.
      const logRows = harness.database
        .select()
        .from(changeLog)
        .where(eq(changeLog.receiptId, card.id))
        .all();
      expect(logRows).toHaveLength(1);
      expect(logRows[0]!.action).toBe('created');
      expect(logRows[0]!.authorId).toBe(TEST_MEMBER.telegramUserId);
      expect(logRows[0]!.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);

      // Exactly one pending «own_media_handed_over» outbox row — the same
      // transaction, no separate «intake» event.
      const outboxRows = harness.database
        .select()
        .from(outbox)
        .where(eq(outbox.receiptId, card.id))
        .all();
      expect(outboxRows).toHaveLength(1);
      expect(outboxRows[0]!.event).toBe('own_media_handed_over');
      expect(outboxRows[0]!.status).toBe('pending');
      expect(outboxRows[0]!.attempts).toBe(0);
    });
  });

  it('stores an optional photo under the month/uuid rule', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const existingProjectId = seedProject(harness.database, 'Альфа');

      const form = buildOwnMediaForm({
        projectId: existingProjectId,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
        photo: new Blob([MINIMAL_JPEG_BYTES], { type: 'image/jpeg' }),
      });
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });

      expect(response.statusCode).toBe(201);
      const card = response.json() as ReceiptCard;
      expect(card.photoPath).toMatch(/^photos\/\d{4}-\d{2}\/[0-9a-f-]{36}\.jpg$/);

      const photoFilePath = path.join(harness.photoDirectory, card.photoPath!);
      expect(existsSync(photoFilePath)).toBe(true);
      expect(readFileSync(photoFilePath)).toEqual(MINIMAL_JPEG_BYTES);
    });
  });

  it('rejects an unknown projectId without creating anything', async () => {
    await withHarness(async (harness) => {
      const form = buildOwnMediaForm({
        projectId: 999,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
        photo: null,
      });
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('project_not_found');
      expect(harness.database.select().from(receipts).all()).toHaveLength(0);
      expect(harness.database.select().from(changeLog).all()).toHaveLength(0);
      expect(harness.database.select().from(outbox).all()).toHaveLength(0);
    });
  });

  it('rejects an unknown mediaTypeId', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const existingProjectId = seedProject(harness.database, 'Альфа');

      const form = buildOwnMediaForm({
        projectId: existingProjectId,
        mediaTypeId: 999,
        quantity: 1,
        photo: null,
      });
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('media_type_not_found');
    });
  });

  it('rejects a quantity below 1', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const existingProjectId = seedProject(harness.database, 'Альфа');

      const form = buildOwnMediaForm({
        projectId: existingProjectId,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 0,
        photo: null,
      });
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('validation_failed');
    });
  });

  it('rejects a form without a projectId — own media never creates a project', async () => {
    await withHarness(async (harness) => {
      // projectName is not a valid own-media field: the project can only be
      // picked from the existing list (issue #25).
      const form = new FormData();
      form.append('projectName', 'Бета');
      form.append('mediaTypeId', String(seededDiskTypeId(harness.database)));
      form.append('quantity', '1');
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('validation_failed');
      expect(harness.database.select().from(projects).all()).toHaveLength(0);
    });
  });

  it('ignores a client-supplied naming and always leaves it empty', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const existingProjectId = seedProject(harness.database, 'Альфа');

      const form = buildOwnMediaForm({
        projectId: existingProjectId,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
        photo: null,
        extraFields: { naming: 'Диск А', projectName: 'Бета' },
      });
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });

      expect(response.statusCode).toBe(201);
      const card = response.json() as ReceiptCard;
      expect(card.naming).toBeNull();
      // The stray projectName created no second project either.
      expect(harness.database.select().from(projects).all()).toHaveLength(1);
    });
  });

  it('rejects a non-multipart own-media request', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ projectId: 1, mediaTypeId: 1, quantity: 1 }),
      });

      expect(response.statusCode).toBe(415);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unsupported_media_type');
    });
  });

  it('rejects an unauthenticated own-media form with 401', async () => {
    await withHarness(async (harness) => {
      const form = buildOwnMediaForm({
        projectId: 1,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
        photo: null,
      });
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unauthenticated');
    }, { member: null });
  });

  it('rejects a photo that is neither jpeg nor png and leaves no orphan', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const existingProjectId = seedProject(harness.database, 'Альфа');

      // A GIF signature, even though the part claims to be a jpeg.
      const form = buildOwnMediaForm({
        projectId: existingProjectId,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
        photo: new Blob([Buffer.from('GIF89a....')], { type: 'image/jpeg' }),
      });
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('photo_unsupported_type');
      expect(harness.database.select().from(receipts).all()).toHaveLength(0);
      expect(listFilesUnder(harness.photoDirectory)).toHaveLength(0);
    });
  });

  it('cleans up the photo file when the own-media transaction is rejected', async () => {
    await withHarness(async (harness) => {
      const form = buildOwnMediaForm({
        projectId: 999,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
      });
      const response = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });

      expect(response.statusCode).toBe(400);
      // The photo was written before the transaction, then rolled back.
      expect(listFilesUnder(harness.photoDirectory)).toHaveLength(0);
    });
  });

  it('rejects a handover on an own-media card — it is born handed over', async () => {
    await withHarness(async (harness) => {
      seedFixtureUser(harness.database);
      const existingProjectId = seedProject(harness.database, 'Альфа');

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

      const handoverResponse = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/handover`,
        payload: {},
      });

      expect(handoverResponse.statusCode).toBe(409);
      const body = handoverResponse.json() as { error: { code: string } };
      expect(body.error.code).toBe('handover_already_marked');
    });
  });
});