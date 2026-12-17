import { describe, expect, it } from 'vitest';
import type { ReceiptListResponse } from '../src/routes/receipts.js';
import type { ProjectSummary } from '../src/routes/projects.js';
import { errorCodeOf } from './support/error-body.js';
import { MINIMAL_JPEG_BYTES, MINIMAL_PNG_BYTES, recordIntakeCard } from './support/fixtures.js';
import { withHarness } from './support/harness.js';

/**
 * Photo serving (issue #70): GET /api/photos/<year-month>/<uuid>.<ext>
 * delivers the bytes of a stored photo to an authenticated member. The URL
 * mirrors the storage tree — a photoPath `photos/<year-month>/<file>` is
 * served from `/api/photos/<year-month>/<file>` — so one scheme covers both
 * a receipt card photo and a project thumbnail.
 */

/**
 * Builds the photo-serving URL for a stored photo's relative path.
 *
 * @param photoPath The `photos/<year-month>/<uuid>.<ext>` path from the API.
 * @returns The URL of the route serving that photo.
 */
function photoUrlFor(photoPath: string): string {
  return `/api/photos/${photoPath.slice('photos/'.length)}`;
}

describe('photo serving (GET /api/photos/<year-month>/<file>)', () => {
  it('serves a stored jpeg photo with its bytes and the image/jpeg content type', async () => {
    await withHarness(async (harness) => {
      const card = await recordIntakeCard(harness, { projectName: 'Альфа', quantity: 3 });
      const photoPath = card.photoPath!;

      const response = await harness.app.inject({
        method: 'GET',
        url: photoUrlFor(photoPath),
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('image/jpeg');
      expect(response.rawPayload).toEqual(MINIMAL_JPEG_BYTES);
    });
  });

  it('serves a stored png photo with the image/png content type', async () => {
    await withHarness(async (harness) => {
      const card = await recordIntakeCard(harness, {
        projectName: 'Бета',
        quantity: 1,
        photo: new Blob([MINIMAL_PNG_BYTES], { type: 'image/png' }),
      });
      const photoPath = card.photoPath!;

      const response = await harness.app.inject({
        method: 'GET',
        url: photoUrlFor(photoPath),
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('image/png');
      expect(response.rawPayload).toEqual(MINIMAL_PNG_BYTES);
    });
  });

  it('refuses a request without initData with 401 unauthenticated', async () => {
    await withHarness(async (harness) => {
      // The photo exists and the default member can serve it; dropping the
      // identity must flip the same request to the standard 401.
      const card = await recordIntakeCard(harness, { projectName: 'Альфа', quantity: 3 });
      harness.setMember(null);

      const response = await harness.app.inject({
        method: 'GET',
        url: photoUrlFor(card.photoPath!),
      });

      expect(response.statusCode).toBe(401);
      expect(errorCodeOf(response)).toBe('unauthenticated');
    });
  });

  it('serves the project thumbnail the GET /api/projects photoPath points at', async () => {
    await withHarness(async (harness) => {
      await recordIntakeCard(harness, { projectName: 'Гамма', quantity: 2 });

      const listResponse = await harness.app.inject({ method: 'GET', url: '/api/projects' });
      expect(listResponse.statusCode).toBe(200);
      const projects = listResponse.json() as ProjectSummary[];
      const project = projects.find((entry) => entry.name === 'Гамма');
      expect(project?.photoPath).not.toBeNull();

      const response = await harness.app.inject({
        method: 'GET',
        url: photoUrlFor(project!.photoPath!),
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('image/jpeg');
      expect(response.rawPayload).toEqual(MINIMAL_JPEG_BYTES);
    });
  });

  it('serves the card photo the GET /api/receipts photoPath points at, keeping photoPath unchanged', async () => {
    await withHarness(async (harness) => {
      const card = await recordIntakeCard(harness, { projectName: 'Дельта', quantity: 5 });

      const listResponse = await harness.app.inject({ method: 'GET', url: '/api/receipts' });
      expect(listResponse.statusCode).toBe(200);
      const list = listResponse.json() as ReceiptListResponse;
      const listedCard = list.receipts.find((entry) => entry.id === card.id);

      // photoPath keeps its historical relative shape: the serving URL is
      // derived from it, it never replaces it (issue #70 compatibility rule).
      expect(listedCard?.photoPath).toBe(card.photoPath);

      const response = await harness.app.inject({
        method: 'GET',
        url: photoUrlFor(listedCard!.photoPath!),
      });

      expect(response.statusCode).toBe(200);
      expect(response.rawPayload).toEqual(MINIMAL_JPEG_BYTES);
    });
  });

  it('marks the served bytes immutable for the uuid-addressed URL', async () => {
    await withHarness(async (harness) => {
      const card = await recordIntakeCard(harness, { projectName: 'Епсилон', quantity: 1 });

      const response = await harness.app.inject({
        method: 'GET',
        url: photoUrlFor(card.photoPath!),
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('private, max-age=86400, immutable');
    });
  });
});

describe('photo serving path validation', () => {
  it('rejects a file name that is not a uuid with 400 validation_failed', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/photos/2026-12/not-a-uuid.jpg',
      });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
    });
  });

  it('rejects an impossible year-month with 400 validation_failed', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/photos/2026-13/00000000-0000-4000-8000-000000000000.jpg',
      });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
    });
  });

  it('rejects a percent-encoded traversal in the file name and never serves the database file', async () => {
    await withHarness(async (harness) => {
      // The harness keeps the SQLite file one level above the photo storage
      // root: an unvalidated path join would serve the database bytes for
      // this request. The encoded traversal must be rejected instead.
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/photos/2026-12/..%2f..%2ftest.db',
      });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
    });
  });

  it('rejects a percent-encoded traversal in the year-month with 400 validation_failed', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/photos/%2e%2e%2f%2e%2e/00000000-0000-4000-8000-000000000000.jpg',
      });

      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('validation_failed');
    });
  });

  it('answers the standard 404 not_found for raw dot segments (unknown-route behavior unchanged)', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/photos/2026-12/../../test.db',
      });

      expect(response.statusCode).toBe(404);
      expect(errorCodeOf(response)).toBe('not_found');
    });
  });
});

describe('photo serving missing file', () => {
  it('answers 404 photo_not_found for a well-formed path with no file on disk', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/photos/2026-12/00000000-0000-4000-8000-000000000000.jpg',
      });

      expect(response.statusCode).toBe(404);
      expect(errorCodeOf(response)).toBe('photo_not_found');
    });
  });
});