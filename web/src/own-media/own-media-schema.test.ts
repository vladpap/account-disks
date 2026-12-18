import { describe, expect, it } from 'vitest';
import {
  MAX_PHOTO_BYTES,
  PHOTO_FIELD_NAME,
  detectImageFormat,
  ownMediaFormSchema,
} from './own-media-schema.js';

/**
 * The client own-media schema mirrors the server's ownMediaFormSchema
 * (server/src/routes/receipts.ts): the server stays the source of truth,
 * the client copy is a UX duplication that catches mistakes before the
 * multipart request goes out (spec #19, Implementation Decisions; #24).
 *
 * The own-media form differs from the intake form in exactly the ways the
 * server schema does: the project is required and references an existing
 * project only (own media never creates one on the spot, story 24), there
 * is no naming field, and the note is the handover note (заметка отдачи).
 * The photo rules are the shared intake photo rules, re-exported for the
 * form; they mirror server/src/domain/photos.ts.
 *
 * Multipart delivers every field as a string, so the tests feed strings
 * exactly like FormData would — the coercion path is the real one.
 */

/** A minimal valid own-media form as multipart strings. */
const VALID_OWN_MEDIA_FORM = {
  projectId: '3',
  mediaTypeId: '1',
  quantity: '2',
};

describe('ownMediaFormSchema', () => {
  it('accepts a valid form with string values and coerces the ids and quantity', () => {
    const result = ownMediaFormSchema.safeParse(VALID_OWN_MEDIA_FORM);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.projectId).toBe(3);
      expect(result.data.mediaTypeId).toBe(1);
      expect(result.data.quantity).toBe(2);
    }
  });

  it('accepts the optional заметка отдачи field', () => {
    const result = ownMediaFormSchema.safeParse({
      ...VALID_OWN_MEDIA_FORM,
      handoverNote: 'Отдано со склада',
    });
    expect(result.success).toBe(true);
  });

  it('rejects a form without a project: own media never creates one on the spot', () => {
    const { projectId: _projectId, ...formWithoutProject } = VALID_OWN_MEDIA_FORM;
    const result = ownMediaFormSchema.safeParse(formWithoutProject);
    expect(result.success).toBe(false);
  });

  it('rejects a project id below 1', () => {
    const result = ownMediaFormSchema.safeParse({
      ...VALID_OWN_MEDIA_FORM,
      projectId: '0',
    });
    expect(result.success).toBe(false);
  });

  it('rejects a quantity below 1', () => {
    const result = ownMediaFormSchema.safeParse({
      ...VALID_OWN_MEDIA_FORM,
      quantity: '0',
    });
    expect(result.success).toBe(false);
  });

  it('rejects a fractional quantity', () => {
    const result = ownMediaFormSchema.safeParse({
      ...VALID_OWN_MEDIA_FORM,
      quantity: '2.5',
    });
    expect(result.success).toBe(false);
  });

  it('rejects a missing media type', () => {
    const { mediaTypeId: _mediaTypeId, ...formWithoutType } = VALID_OWN_MEDIA_FORM;
    const result = ownMediaFormSchema.safeParse(formWithoutType);
    expect(result.success).toBe(false);
  });
});

describe('photo rules re-exported for the own-media form', () => {
  it('mirrors the server 10 MB limit and the exact photo part name', () => {
    expect(MAX_PHOTO_BYTES).toBe(10 * 1024 * 1024);
    expect(PHOTO_FIELD_NAME).toBe('photo');
  });

  it('identifies image formats by file signature like the server does', () => {
    expect(detectImageFormat(new Uint8Array([0xff, 0xd8, 0xff]))).toBe('jpeg');
    expect(detectImageFormat(new Uint8Array([0x47, 0x49, 0x46]))).toBeNull();
  });
});