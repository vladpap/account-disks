import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { HttpError } from '../src/errors.js';
import { createTestHarness, type TestHarness } from './support/harness.js';

/**
 * Runs one test against a fresh harness and always closes it afterwards.
 */
async function withHarness(run: (harness: TestHarness) => Promise<void>): Promise<void> {
  const harness = createTestHarness();
  try {
    await run(harness);
  } finally {
    await harness.close();
  }
}

describe('unified error handling', () => {
  it('maps zod validation failures to 400 with structured details', async () => {
    await withHarness(async (harness) => {
      const receiptBodySchema = z.object({ quantity: z.number().int().min(1) });
      harness.app.post('/probe', (request) => {
        receiptBodySchema.parse(request.body);
        return { ok: true };
      });

      const response = await harness.app.inject({
        method: 'POST',
        url: '/probe',
        payload: { quantity: 'many' },
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as {
        error: { code: string; details?: { path: string; message: string }[] };
      };
      expect(body.error.code).toBe('validation_failed');
      expect(body.error.details).toEqual([
        { path: 'quantity', message: expect.any(String) },
      ]);
    });
  });

  it('passes HttpError status code and code through', async () => {
    await withHarness(async (harness) => {
      harness.app.get('/probe', () => {
        throw new HttpError(403, 'forbidden', 'Administrator role required');
      });

      const response = await harness.app.inject({ method: 'GET', url: '/probe' });

      expect(response.statusCode).toBe(403);
      const body = response.json() as { error: { code: string; message: string } };
      expect(body.error).toEqual({
        code: 'forbidden',
        message: 'Administrator role required',
      });
    });
  });

  it('answers unknown routes with a structured 404', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({ method: 'GET', url: '/no-such-route' });

      expect(response.statusCode).toBe(404);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('not_found');
    });
  });

  it('hides internal failures behind a 500', async () => {
    await withHarness(async (harness) => {
      harness.app.get('/probe', () => {
        throw new Error('secret internal detail');
      });

      const response = await harness.app.inject({ method: 'GET', url: '/probe' });

      expect(response.statusCode).toBe(500);
      const body = response.json() as { error: { code: string; message: string } };
      expect(body.error.code).toBe('internal_error');
      expect(JSON.stringify(body)).not.toContain('secret internal detail');
    });
  });
});