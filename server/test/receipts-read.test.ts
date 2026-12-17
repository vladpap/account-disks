import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { receipts } from '../src/db/schema.js';
import { seededDiskTypeId } from './support/fixtures.js';
import { ADMINISTRATOR_MEMBER, TEST_MEMBER, withHarness } from './support/harness.js';

/**
 * Card read (issue #24): GET /api/receipts/:id answers with the card after
 * a successful intake. Visibility follows decision #3: softly deleted cards
 * are invisible to participants and visible to administrators.
 */

/** The card body shape the API answers with. */
interface ReadCard {
  id: number;
  kind: string;
  quantity: number;
  projectId: number;
  photoPath: string | null;
}

/** First bytes of a real JPEG file; the server validates the signature. */
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

describe('receipt read (GET /api/receipts/:id)', () => {
  it('returns the card recorded by a successful intake', async () => {
    await withHarness(async (harness) => {
      const form = new FormData();
      form.append('projectName', 'Альфа');
      form.append('mediaTypeId', String(seededDiskTypeId(harness.database)));
      form.append('quantity', '2');
      form.append('photo', new Blob([JPEG_BYTES], { type: 'image/jpeg' }), 'photo.jpg');
      const createResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });
      expect(createResponse.statusCode).toBe(201);
      const created = createResponse.json();

      const readResponse = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts/${(created as ReadCard).id}`,
      });

      expect(readResponse.statusCode).toBe(200);
      expect(readResponse.json()).toEqual(created);
    });
  });

  it('answers 404 receipt_not_found for an unknown card id', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts/999',
      });

      expect(response.statusCode).toBe(404);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('receipt_not_found');
    });
  });

  it('rejects a malformed card id with a validation error', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts/not-a-number',
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('validation_failed');
    });
  });

  it('rejects an unauthenticated card read with 401', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts/1',
      });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unauthenticated');
    }, { member: null });
  });

  it('hides a softly deleted card from participants', async () => {
    await withHarness(async (harness) => {
      const form = new FormData();
      form.append('projectName', 'Альфа');
      form.append('mediaTypeId', String(seededDiskTypeId(harness.database)));
      form.append('quantity', '1');
      form.append('photo', new Blob([JPEG_BYTES], { type: 'image/jpeg' }), 'photo.jpg');
      const createResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });
      const cardId = (createResponse.json() as ReadCard).id;

      // Soft-delete the card (decision #3). deletedBy just references an
      // existing user; the test is about visibility, not who deleted.
      harness.database
        .update(receipts)
        .set({ deletedAt: '2026-12-17T10:00:00.000Z', deletedBy: TEST_MEMBER.telegramUserId })
        .where(eq(receipts.id, cardId))
        .run();

      const participantResponse = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts/${cardId}`,
      });

      expect(participantResponse.statusCode).toBe(404);
      expect((participantResponse.json() as { error: { code: string } }).error.code).toBe('receipt_not_found');
    });
  });

  it('shows a softly deleted card to an administrator', async () => {
    await withHarness(async (harness) => {
      const form = new FormData();
      form.append('projectName', 'Альфа');
      form.append('mediaTypeId', String(seededDiskTypeId(harness.database)));
      form.append('quantity', '1');
      form.append('photo', new Blob([JPEG_BYTES], { type: 'image/jpeg' }), 'photo.jpg');
      const createResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });
      const cardId = (createResponse.json() as ReadCard).id;

      harness.database
        .update(receipts)
        .set({ deletedAt: '2026-12-17T10:00:00.000Z', deletedBy: ADMINISTRATOR_MEMBER.telegramUserId })
        .where(eq(receipts.id, cardId))
        .run();

      const response = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts/${cardId}`,
      });

      expect(response.statusCode).toBe(200);
      expect((response.json() as ReadCard).id).toBe(cardId);
    }, { member: ADMINISTRATOR_MEMBER });
  });
});