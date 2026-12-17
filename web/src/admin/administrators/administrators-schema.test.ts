import { describe, expect, it } from 'vitest';
import { grantAdministratorSchema } from './administrators-schema.js';

/**
 * Ticket #55 (spec #20): the grant form catches mistakes before the
 * POST /api/admins request goes out. The server's
 * grantAdministratorBodySchema (server/src/routes/administrators.ts) is
 * the source of truth; this mirror duplicates the same field names and
 * rules — a UX duplication only, never a second validation authority.
 *
 * The form delivers both fields as strings (text inputs), so the id is
 * coerced exactly like the server coerces it.
 */

describe('grantAdministratorSchema', () => {
  it('accepts a well-formed draft and coerces the id', () => {
    const result = grantAdministratorSchema.safeParse({
      telegramUserId: '12345',
      firstName: 'Иван',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ telegramUserId: 12345, firstName: 'Иван' });
    }
  });

  it('trims the name before submitting it', () => {
    const result = grantAdministratorSchema.safeParse({
      telegramUserId: '42',
      firstName: '  Иван  ',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.firstName).toBe('Иван');
    }
  });

  it('rejects an id that is not a number', () => {
    const result = grantAdministratorSchema.safeParse({
      telegramUserId: 'abc',
      firstName: 'Иван',
    });
    expect(result.success).toBe(false);
  });

  it('rejects an empty id', () => {
    const result = grantAdministratorSchema.safeParse({
      telegramUserId: '',
      firstName: 'Иван',
    });
    expect(result.success).toBe(false);
  });

  it('rejects an id that is not positive', () => {
    for (const telegramUserId of ['0', '-5']) {
      const result = grantAdministratorSchema.safeParse({ telegramUserId, firstName: 'Иван' });
      expect(result.success).toBe(false);
    }
  });

  it('rejects an id that is not a whole number', () => {
    const result = grantAdministratorSchema.safeParse({
      telegramUserId: '1.5',
      firstName: 'Иван',
    });
    expect(result.success).toBe(false);
  });

  it('rejects an empty or whitespace-only name', () => {
    for (const firstName of ['', '   ']) {
      const result = grantAdministratorSchema.safeParse({ telegramUserId: '42', firstName });
      expect(result.success).toBe(false);
    }
  });

  it('reports both field rules at once', () => {
    const result = grantAdministratorSchema.safeParse({ telegramUserId: 'x', firstName: '' });
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path[0]);
      expect(paths).toContain('telegramUserId');
      expect(paths).toContain('firstName');
    }
  });
});