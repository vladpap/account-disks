import { describe, expect, it } from 'vitest';
import { requireMember } from '../src/auth/middleware.js';
import type { Member } from '../src/auth/member.js';
import { TEST_MEMBER, withHarness, type TestHarness } from './support/harness.js';

/**
 * Registers a probe route that reports the authenticated member, guarded
 * by requireMember, so tests observe the middleware through the HTTP seam.
 */
function registerProtectedProbe(harness: TestHarness): void {
  harness.app.get('/protected', { preHandler: requireMember }, (request) => request.member);
}

describe('member authentication', () => {
  it('attaches the substituted test member to requests', async () => {
    await withHarness(async (harness) => {
      registerProtectedProbe(harness);

      const response = await harness.app.inject({ method: 'GET', url: '/protected' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(TEST_MEMBER);
    });
  });

  it('carries the administrator flag to the request', async () => {
    const administrator: Member = { telegramUserId: 47110002, isAdmin: true };
    await withHarness(async (harness) => {
      registerProtectedProbe(harness);

      const response = await harness.app.inject({ method: 'GET', url: '/protected' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(administrator);
    }, { member: administrator });
  });

  it('rejects requests without a resolved member with 401', async () => {
    await withHarness(async (harness) => {
      registerProtectedProbe(harness);

      const response = await harness.app.inject({ method: 'GET', url: '/protected' });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unauthenticated');
    }, { member: null });
  });
});