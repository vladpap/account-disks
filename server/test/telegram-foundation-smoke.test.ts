/**
 * Smoke test for the Telegram-integration foundation (issue #33).
 *
 * The agreed testing seam (issue #18, Testing Decisions): "the application
 * with a substituted Telegram client and injected clocks". This test proves
 * the application builds through the single composition point with the fake
 * client and an injected clock, keeps serving HTTP, and holds exactly the
 * dependencies it was given. Nothing here talks to real Telegram
 * (decision #15).
 */
import { describe, expect, it } from 'vitest';
import type { Clock } from '../src/telegram/clock.js';
import { withHarness } from './support/harness.js';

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

        // The app holds the very dependencies it was injected with.
        expect(harness.telegramClient).toBeDefined();
        expect(harness.app.telegramClient).toBe(harness.telegramClient);
        expect(harness.app.clock).toBe(fixedClock);
        expect(harness.clock).toBe(fixedClock);

        // The foundation slice triggers no Telegram traffic on its own.
        expect(harness.telegramClient.sentPhotoMessages).toEqual([]);
        expect(harness.telegramClient.membershipChecks).toEqual([]);
      },
      { clock: fixedClock },
    );
  });
});