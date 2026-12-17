import { describe, expect, it } from 'vitest';
import { referenceNameSchema } from './reference-data-schema.js';

/**
 * The reference-data name schema mirror (issue #54).
 *
 * The schema mirrors the server's rename/add body schemas
 * (projectRenameBodySchema in server/src/routes/projects.ts and
 * mediaTypeNameBodySchema in server/src/routes/media-types.ts): a
 * trimmed, non-empty name. The mirror catches the same mistakes before
 * the request goes out; the server stays the validation authority.
 */
describe('referenceNameSchema', () => {
  it('accepts a normal name', () => {
    const result = referenceNameSchema.safeParse({ name: 'Диск' });
    expect(result.success).toBe(true);
  });

  it('trims the surrounding whitespace, like the server schema does', () => {
    const result = referenceNameSchema.safeParse({ name: '  LTO-кассета  ' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.name).toBe('LTO-кассета');
    }
  });

  it('rejects an empty name', () => {
    const result = referenceNameSchema.safeParse({ name: '' });
    expect(result.success).toBe(false);
  });

  it('rejects a whitespace-only name', () => {
    const result = referenceNameSchema.safeParse({ name: '   ' });
    expect(result.success).toBe(false);
  });

  it('rejects a missing name', () => {
    const result = referenceNameSchema.safeParse({});
    expect(result.success).toBe(false);
  });
});