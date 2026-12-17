import { describe, expect, it } from 'vitest';
import { photoUrlFromStoragePath } from './photo-url.js';

/**
 * Photos are stored under the relative path `photos/<year-month>/<file>`
 * (server/src/domain/photos.ts) and served from
 * `GET /api/photos/<year-month>/<file>` (server/src/routes/photos.ts,
 * issue #70): the serving URL is the storage path under the /api prefix,
 * with the `photos/` root kept. This pure mapping is unit-tested here so
 * the thumbnail loader never assembles a URL ad hoc.
 *
 * The expected URLs are the route shape pinned by the server's own path
 * params schema (a year-month folder and a uuid .jpg/.png name), not a
 * recomputation of the code.
 */

describe('photoUrlFromStoragePath', () => {
  it('maps a stored photo path to its serving URL', () => {
    expect(photoUrlFromStoragePath('photos/2026-12/3f2b8c1a-4d5e-4f60-8a1b-2c3d4e5f6071.jpg')).toBe(
      '/api/photos/2026-12/3f2b8c1a-4d5e-4f60-8a1b-2c3d4e5f6071.jpg',
    );
    expect(photoUrlFromStoragePath('photos/2026-01/aaaaaaaabbbbccccddddeeeeffff0000.png')).toBe(
      '/api/photos/2026-01/aaaaaaaabbbbccccddddeeeeffff0000.png',
    );
  });

  it('returns null for a project without a photo', () => {
    // photoPath is null in the API payloads when no card of the project
    // has a photo; there is no URL to build.
    expect(photoUrlFromStoragePath(null)).toBeNull();
  });

  it('returns null for a path outside the photos storage tree', () => {
    // Defensive: the server only ever produces photos/ paths, but a
    // payload from anywhere else must not turn into an arbitrary URL.
    expect(photoUrlFromStoragePath('')).toBeNull();
    expect(photoUrlFromStoragePath('other/2026-12/file.jpg')).toBeNull();
    expect(photoUrlFromStoragePath('/photos/2026-12/file.jpg')).toBeNull();
    expect(photoUrlFromStoragePath('photos')).toBeNull();
  });
});