/**
 * Smoke test for the Telegram-integration foundation (issue #33).
 *
 * The agreed testing seam (issue #18, Testing Decisions): "the application
 * with a substituted Telegram client and injected clocks". This test proves
 * the application builds through the single composition point (buildApp)
 * with the fake client and an injected clock, keeps serving HTTP, and that
 * the production-style composition — buildApp called directly over a fresh
 * database, the way src/index.ts does — still succeeds. The injected
 * instances travel through AppDependencies and are exposed by the harness;
 * nothing is decorated on the Fastify instance beyond the outbox sender.
 * Nothing here talks to real Telegram (decision #15).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { openDatabase } from '../src/db/client.js';
import { createAppLogger } from '../src/logging/logger.js';
import type { Clock } from '../src/telegram/clock.js';
import { createFakeTelegramClient } from './support/fake-telegram-client.js';
import { TEST_MEMBER, withHarness } from './support/harness.js';
import { createImmediateSenderWait } from './support/sender-time.js';

/** A fixed instant so the test never depends on real time. */
const FIXED_CLOCK_INSTANT = new Date('2026-12-17T12:00:00.000Z');

describe('Telegram foundation smoke (issue #33)', () => {
  it('builds the application with the fake Telegram client and an injected clock', async () => {
    const fixedClock: Clock = { now: () => FIXED_CLOCK_INSTANT };

    await withHarness(
      async (harness) => {
        // The application still serves HTTP with the new dependencies.
        const response = await harness.app.inject({ method: 'GET', url: '/health' });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ status: 'ok' });

        // The harness built the app through AppDependencies with the very
        // fake client and clock it exposes, so the injected seams are the
        // ones the application runs on.
        expect(harness.telegramClient).toBeDefined();
        expect(harness.clock).toBe(fixedClock);

        // The foundation slice triggers no Telegram traffic on its own.
        expect(harness.telegramClient.sentPhotoMessages).toEqual([]);
        expect(harness.telegramClient.membershipChecks).toEqual([]);
      },
      { clock: fixedClock },
    );
  });

  it('keeps the production-style composition working: buildApp over a fresh database', async () => {
    // src/index.ts composes the application the same way — buildApp with
    // the injected Telegram client, clock, and pause seam over an opened
    // database. This test drives that composition directly, outside the
    // harness, so the wiring cannot rot behind the harness's convenience.
    const fixedClock: Clock = { now: () => FIXED_CLOCK_INSTANT };
    const temporaryDirectory = mkdtempSync(path.join(tmpdir(), 'account-disks-smoke-'));
    const silentLogger = createAppLogger({ level: 'silent' });
    const telegramClient = createFakeTelegramClient();

    try {
      const { database, close: closeDatabase } = openDatabase(path.join(temporaryDirectory, 'test.db'));
      try {
        const app = buildApp({
          database,
          memberResolver: () => TEST_MEMBER,
          photoStorageDirectory: path.join(temporaryDirectory, 'photo-storage'),
          // The data directory production resolves as path.dirname of
          // the database path (ticket #68); the temp dir is that parent.
          dataDirectory: temporaryDirectory,
          telegramClient,
          clock: fixedClock,
          logger: silentLogger,
          senderWait: createImmediateSenderWait(),
        });
        try {
          const response = await app.inject({ method: 'GET', url: '/health' });
          expect(response.statusCode).toBe(200);
          expect(response.json()).toEqual({ status: 'ok' });
        } finally {
          await app.close();
        }
      } finally {
        closeDatabase();
      }
    } finally {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });
});