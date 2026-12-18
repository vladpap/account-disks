import { describe, expect, it } from 'vitest';
import { canOpenAdminSection } from './admin-access.js';

/**
 * The role gate of the admin section (issue #48, spec #20). The ticket
 * criterion — «Админ-раздел SPA виден только администраторам» — is
 * pinned here as a pure predicate over the member the initData session
 * check (GET /api/me) returned:
 *
 * - an administrator (isAdmin: true) sees the admin section;
 * - a participant (isAdmin: false) never does.
 *
 * Hiding only, never protection: every admin endpoint enforces the role
 * server-side (requireAdmin), so a participant who bypasses the
 * interface still gets a 403 from the API.
 */
describe('canOpenAdminSection', () => {
  it('opens the admin section for an administrator', () => {
    expect(canOpenAdminSection({ telegramUserId: 47110002, isAdmin: true })).toBe(true);
  });

  it('keeps the admin section hidden for a participant', () => {
    expect(canOpenAdminSection({ telegramUserId: 47110001, isAdmin: false })).toBe(false);
  });
});