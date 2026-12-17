import { describe, expect, it } from 'vitest';
import {
  MAX_PHOTO_BYTES,
  detectImageFormat,
  intakeFormSchema,
} from './intake-schema.js';

/**
 * The client intake schema mirrors the server's intakeFormSchema
 * (server/src/routes/receipts.ts): the server stays the source of truth,
 * the client copy is a UX duplication that catches mistakes before the
 * multipart request goes out (spec #19, Implementation Decisions; #24).
 *
 * Multipart delivers every field as a string, so the tests feed strings
 * exactly like FormData would — the coercion path is the real one.
 */

/** A minimal valid intake form as multipart strings. */
const VALID_EXISTING_PROJECT_FORM = {
  projectId: '3',
  mediaTypeId: '1',
  quantity: '2',
};

describe('intakeFormSchema', () => {
  it('accepts a valid form for an existing project with string values', () => {
    const result = intakeFormSchema.safeParse(VALID_EXISTING_PROJECT_FORM);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.projectId).toBe(3);
      expect(result.data.mediaTypeId).toBe(1);
      expect(result.data.quantity).toBe(2);
    }
  });

  it('accepts a valid form that creates a new project by name', () => {
    const result = intakeFormSchema.safeParse({
      projectName: 'Проект о море',
      mediaTypeId: '2',
      quantity: '1',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.projectName).toBe('Проект о море');
    }
  });

  it('trims the project name like the server does', () => {
    const result = intakeFormSchema.safeParse({
      projectName: '  Проект о море  ',
      mediaTypeId: '2',
      quantity: '1',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.projectName).toBe('Проект о море');
    }
  });

  it('accepts the optional именование and заметка поступления fields', () => {
    const result = intakeFormSchema.safeParse({
      ...VALID_EXISTING_PROJECT_FORM,
      naming: 'Море 2026',
      intakeNote: 'Снято на HDCAM',
    });
    expect(result.success).toBe(true);
  });

  it('rejects a quantity below 1', () => {
    const result = intakeFormSchema.safeParse({
      ...VALID_EXISTING_PROJECT_FORM,
      quantity: '0',
    });
    expect(result.success).toBe(false);
  });

  it('rejects a fractional quantity', () => {
    const result = intakeFormSchema.safeParse({
      ...VALID_EXISTING_PROJECT_FORM,
      quantity: '2.5',
    });
    expect(result.success).toBe(false);
  });

  it('rejects a missing media type', () => {
    const { mediaTypeId: _mediaTypeId, ...formWithoutType } = VALID_EXISTING_PROJECT_FORM;
    const result = intakeFormSchema.safeParse(formWithoutType);
    expect(result.success).toBe(false);
  });

  it('rejects a form that names both a project id and a project name', () => {
    const result = intakeFormSchema.safeParse({
      projectId: '3',
      projectName: 'Проект о море',
      mediaTypeId: '1',
      quantity: '1',
    });
    expect(result.success).toBe(false);
  });

  it('rejects a form that names no project at all', () => {
    const result = intakeFormSchema.safeParse({
      mediaTypeId: '1',
      quantity: '1',
    });
    expect(result.success).toBe(false);
  });

  it('rejects a blank project name', () => {
    const result = intakeFormSchema.safeParse({
      projectName: '   ',
      mediaTypeId: '1',
      quantity: '1',
    });
    expect(result.success).toBe(false);
  });

  it('rejects a project id below 1', () => {
    const result = intakeFormSchema.safeParse({
      ...VALID_EXISTING_PROJECT_FORM,
      projectId: '0',
    });
    expect(result.success).toBe(false);
  });
});

describe('detectImageFormat', () => {
  it('identifies a JPEG file by its signature', () => {
    const jpegHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00]);
    expect(detectImageFormat(jpegHeader)).toBe('jpeg');
  });

  it('identifies a PNG file by its signature', () => {
    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(detectImageFormat(pngHeader)).toBe('png');
  });

  it('returns null for any other file', () => {
    const gifHeader = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
    expect(detectImageFormat(gifHeader)).toBeNull();
  });

  it('returns null for empty or truncated bytes', () => {
    expect(detectImageFormat(new Uint8Array())).toBeNull();
    expect(detectImageFormat(new Uint8Array([0xff, 0xd8]))).toBeNull();
  });
});

describe('photo limits', () => {
  it('mirrors the server 10 MB photo limit', () => {
    expect(MAX_PHOTO_BYTES).toBe(10 * 1024 * 1024);
  });
});