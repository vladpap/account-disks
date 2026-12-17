import { describe, expect, it } from 'vitest';
import {
  MAX_PHOTO_BYTES,
  buildPhotoRelativePath,
  detectImageFormat,
} from '../src/domain/photos.js';

/**
 * Photo rules at intake (issue #24, docs/data-model.md): only jpeg and png
 * are accepted, identified by their file signature rather than the client's
 * declared content type, and stored under `photos/<year-month>/<uuid>.<ext>`
 * with the month taken from the business (Moscow) intake date.
 */

/** First bytes of a real JPEG file (JFIF and Exif variants share FF D8 FF). */
const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

/** First bytes of a real PNG file (the full 8-byte PNG signature). */
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('detectImageFormat', () => {
  it('recognizes a jpeg file by its signature', () => {
    expect(detectImageFormat(Buffer.concat([JPEG_HEADER, Buffer.from('rest of the file')]))).toBe('jpeg');
  });

  it('recognizes a png file by its signature', () => {
    expect(detectImageFormat(Buffer.concat([PNG_HEADER, Buffer.from([0x00, 0x01, 0x02])]))).toBe('png');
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
    expect(detectImageFormat(Buffer.from([0xff, 0xd8]))).toBeNull();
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