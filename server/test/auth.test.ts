import { describe, expect, it } from 'vitest';
import { requireAdmin, requireMember } from '../src/auth/middleware.js';
import { ADMINISTRATOR_MEMBER, TEST_MEMBER, withHarness, type TestHarness } from './support/harness.js';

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
    await withHarness(async (harness) => {
      registerProtectedProbe(harness);

      const response = await harness.app.inject({ method: 'GET', url: '/protected' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(ADMINISTRATOR_MEMBER);
    }, { member: ADMINISTRATOR_MEMBER });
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

describe('admin authorization', () => {
  /**
   * Registers a probe route guarded by requireAdmin so tests observe the
   * guard through the HTTP seam.
   */
  function registerAdminProbe(harness: TestHarness): void {
    harness.app.get('/admin-only', { preHandler: requireAdmin }, (request) => request.member);
  }

  it('lets an administrator through', async () => {
    await withHarness(async (harness) => {
      registerAdminProbe(harness);

      const response = await harness.app.inject({ method: 'GET', url: '/admin-only' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(ADMINISTRATOR_MEMBER);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('rejects a participant with 403 forbidden', async () => {
    await withHarness(async (harness) => {
      registerAdminProbe(harness);

      const response = await harness.app.inject({ method: 'GET', url: '/admin-only' });

      expect(response.statusCode).toBe(403);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('forbidden');
    }, { member: TEST_MEMBER });
  });

  it('rejects a request without a resolved member with 401', async () => {
    await withHarness(async (harness) => {
      registerAdminProbe(harness);

      const response = await harness.app.inject({ method: 'GET', url: '/admin-only' });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unauthenticated');
    }, { member: null });
  });
});