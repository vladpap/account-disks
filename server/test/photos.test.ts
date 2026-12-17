import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_PHOTO_BYTES,
  buildPhotoRelativePath,
  detectImageFormat,
  readPhotoFile,
  savePhotoFile,
} from '../src/domain/photos.js';
import { MINIMAL_JPEG_BYTES, MINIMAL_PNG_BYTES } from './support/fixtures.js';

/**
 * Photo rules at intake (issue #24, docs/data-model.md): only jpeg and png
 * are accepted, identified by their file signature rather than the client's
 * declared content type, and stored under `photos/<year-month>/<uuid>.<ext>`
 * with the month taken from the business (Moscow) intake date.
 */

describe('detectImageFormat', () => {
  it('recognizes a jpeg file by its signature', () => {
    expect(detectImageFormat(MINIMAL_JPEG_BYTES)).toBe('jpeg');
  });

  it('recognizes a png file by its signature', () => {
    expect(detectImageFormat(MINIMAL_PNG_BYTES)).toBe('png');
  });

  it('rejects a gif file', () => {
    expect(detectImageFormat(Buffer.from('GIF89a....'))).toBeNull();
  });

  it('rejects plain text pretending to be an image', () => {
    expect(detectImageFormat(Buffer.from('<script>alert(1)</script>'))).toBeNull();
  });

  it('rejects an empty buffer', () => {
    expect(detectImageFormat(Buffer.alloc(0))).toBeNull();
  });

  it('rejects a buffer shorter than any signature', () => {
    expect(detectImageFormat(MINIMAL_JPEG_BYTES.subarray(0, 2))).toBeNull();
  });
});

describe('buildPhotoRelativePath', () => {
  it('places a jpeg under the year-month folder with a .jpg extension', () => {
    const relativePath = buildPhotoRelativePath('2026-12-17', 'jpeg');

    expect(relativePath).toMatch(/^photos\/2026-12\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/);
  });

  it('places a png under the year-month folder with a .png extension', () => {
    const relativePath = buildPhotoRelativePath('2014-10-26', 'png');

    expect(relativePath).toMatch(/^photos\/2014-10\/[0-9a-f-]{36}\.png$/);
  });

  it('generates a different path for every call (uuid name)', () => {
    const firstPath = buildPhotoRelativePath('2026-12-17', 'jpeg');
    const secondPath = buildPhotoRelativePath('2026-12-17', 'jpeg');

    expect(firstPath).not.toBe(secondPath);
  });
});

describe('MAX_PHOTO_BYTES', () => {
  it('is 10 MB (the Bot API photo limit the notification must respect)', () => {
    expect(MAX_PHOTO_BYTES).toBe(10 * 1024 * 1024);
  });
});

/**
 * Runs the test body against a fresh temporary photo storage root and
 * always removes it afterwards (the read tests need real files on disk).
 *
 * @param run The test body; receives the temporary storage root.
 */
function withTemporaryPhotoStorage(run: (storageRoot: string) => void): void {
  const storageRoot = mkdtempSync(path.join(tmpdir(), 'account-disks-photos-'));
  try {
    run(storageRoot);
  } finally {
    rmSync(storageRoot, { recursive: true, force: true });
  }
}

describe('readPhotoFile', () => {
  it('returns the photo bytes stored under the relative path', () => {
    withTemporaryPhotoStorage((storageRoot) => {
      savePhotoFile(storageRoot, 'photos/2026-12/stored-photo.jpg', MINIMAL_JPEG_BYTES);

      expect(readPhotoFile(storageRoot, 'photos/2026-12/stored-photo.jpg')).toEqual(MINIMAL_JPEG_BYTES);
    });
  });

  it('returns null when no file is stored under the path', () => {
    withTemporaryPhotoStorage((storageRoot) => {
      expect(readPhotoFile(storageRoot, 'photos/2026-12/missing-photo.jpg')).toBeNull();
    });
  });
});