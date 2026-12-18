import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestHarness, TEMPORARY_DIRECTORY_PREFIX, type TestHarness } from './support/harness.js';

/**
 * SPA static serving (issue #40, ADR 0001): the server process serves the
 * built mini app next to the API. These tests pin the contract through the
 * HTTP seam:
 * - index.html and asset files are served from the configured directory;
 * - unknown non-API GET paths fall back to index.html (history fallback),
 *   so SPA deep links work;
 * - the fallback NEVER shadows /api routes or /health: unknown /api paths
 *   keep the structured JSON 404 and real API routes keep answering;
 * - without a configured SPA directory the server keeps its old behavior
 *   (structured JSON 404 for every unknown route).
 */

const INDEX_HTML_BODY = '<!doctype html><html><body>mini app frame</body></html>';
const ASSET_BODY = 'console.log("asset");';

describe('SPA static serving', () => {
  let temporaryDirectory: string;
  let spaDirectory: string;
  let harness: TestHarness;

  beforeAll(() => {
    temporaryDirectory = mkdtempSync(path.join(tmpdir(), TEMPORARY_DIRECTORY_PREFIX));
    spaDirectory = path.join(temporaryDirectory, 'web-dist');
    mkdirSync(path.join(spaDirectory, 'assets'), { recursive: true });
    writeFileSync(path.join(spaDirectory, 'index.html'), INDEX_HTML_BODY);
    writeFileSync(path.join(spaDirectory, 'assets', 'app.js'), ASSET_BODY);
    // A file OUTSIDE the SPA directory: the traversal tests assert its
    // content never reaches a client.
    writeFileSync(path.join(temporaryDirectory, 'secret.txt'), 'TOP-SECRET-OUTSIDE-SPA');
    harness = createTestHarness({ spaDirectory });
  });

  afterAll(async () => {
    await harness.close();
    rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  it('serves index.html at the root path', async () => {
    const response = await harness.app.inject({ method: 'GET', url: '/' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.body).toBe(INDEX_HTML_BODY);
  });

  it('serves asset files from the SPA directory', async () => {
    const response = await harness.app.inject({ method: 'GET', url: '/assets/app.js' });

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe(ASSET_BODY);
  });

  it('falls back to index.html for unknown non-API GET paths (history fallback)', async () => {
    const response = await harness.app.inject({ method: 'GET', url: '/projects/42' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.body).toBe(INDEX_HTML_BODY);
  });

  it('never shadows /api routes: an unknown /api path keeps the structured JSON 404', async () => {
    const response = await harness.app.inject({ method: 'GET', url: '/api/definitely-unknown' });

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('not_found');
  });

  it('never shadows /health: the public health route keeps answering JSON', async () => {
    const response = await harness.app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('never shadows authenticated API routes: /api/me still answers through the API', async () => {
    const response = await harness.app.inject({ method: 'GET', url: '/api/me' });

    // The harness substitutes a member, so this must be the API answer,
    // not the SPA's index.html.
    expect(response.statusCode).toBe(200);
    expect(response.json().telegramUserId).toBeTypeOf('number');
  });

  it('keeps the structured JSON 404 for unknown non-GET paths', async () => {
    const response = await harness.app.inject({ method: 'POST', url: '/unknown-page', payload: {} });

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('not_found');
  });

  it('never serves files outside the SPA directory', async () => {
    const encodedTraversal = await harness.app.inject({
      method: 'GET',
      url: '/%2e%2e%2fsecret.txt',
    });
    const plainTraversal = await harness.app.inject({
      method: 'GET',
      url: '/../secret.txt',
    });

    for (const response of [encodedTraversal, plainTraversal]) {
      expect(response.body).not.toContain('TOP-SECRET-OUTSIDE-SPA');
    }
  });
});

describe('SPA static serving without a configured directory', () => {
  let harness: TestHarness;

  beforeAll(() => {
    harness = createTestHarness();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('keeps the structured JSON 404 for unknown routes', async () => {
    const response = await harness.app.inject({ method: 'GET', url: '/anything' });

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('not_found');
  });

  it('keeps serving /health and the API as before', async () => {
    const health = await harness.app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
  });
});