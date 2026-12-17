import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestHarness } from './support/harness.js';

describe('test harness', () => {
  it('backs the application with a temporary database removed on close', async () => {
    const harness = createTestHarness();

    try {
      // The database lives in the system temporary area, never in the repo.
      expect(existsSync(harness.databasePath)).toBe(true);
      expect(path.dirname(path.dirname(harness.databasePath))).toBe(path.resolve(tmpdir()));

      // The application serves requests while the database is open.
      const response = await harness.app.inject({ method: 'GET', url: '/health' });
      expect(response.statusCode).toBe(200);
    } finally {
      await harness.close();
    }

    expect(existsSync(harness.databasePath)).toBe(false);
  });
});