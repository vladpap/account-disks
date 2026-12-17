import { describe, expect, it } from 'vitest';
import { requireMember } from '../src/auth/middleware.js';
import type { Member } from '../src/auth/member.js';
import { createTestHarness, TEST_MEMBER, type TestHarness } from './support/harness.js';

/**
 * Registers a probe route that reports the authenticated member, guarded
 * by requireMember, so tests observe the middleware through the HTTP seam.
 */
function registerProtectedProbe(harness: TestHarness): void {
  harness.app.get('/protected', { preHandler: requireMember }, (request) => request.member);
}

describe('member authentication', () => {
  it('attaches the substituted test member to requests', async () => {
    const harness = createTestHarness();
    try {
      registerProtectedProbe(harness);

      const response = await harness.app.inject({ method: 'GET', url: '/protected' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(TEST_MEMBER);
    } finally {
      await harness.close();
    }
  });

  it('carries the administrator flag to the request', async () => {
    const administrator: Member = { telegramUserId: 47110002, isAdmin: true };
    const harness = createTestHarness({ member: administrator });
    try {
      registerProtectedProbe(harness);

      const response = await harness.app.inject({ method: 'GET', url: '/protected' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(administrator);
    } finally {
      await harness.close();
    }
  });

  it('rejects requests without a resolved member with 401', async () => {
    const harness = createTestHarness({ member: null });
    try {
      registerProtectedProbe(harness);

      const response = await harness.app.inject({ method: 'GET', url: '/protected' });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unauthenticated');
    } finally {
      await harness.close();
    }
  });
});