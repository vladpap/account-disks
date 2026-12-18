import { describe, expect, it } from 'vitest';
import { SENDER_SILENCE_LIMIT_MS } from '../src/routes/healthz.js';
import { withHarness } from './support/harness.js';
import { createControllableClock } from './support/sender-time.js';

/**
 * Integration tests for the /healthz liveness contract (ticket #59, spec
 * #21 decision #16): 200 while the system is alive — database reachable
 * and the outbox sender active — 503 when the sender has been silent for
 * MORE than the named limit or the database is unreachable.
 *
 * Every test runs on the shared harness seam (temporary SQLite, fake
 * Telegram client, controllable clock) with the failure substitutions the
 * ticket requires: the clock advances past the silence limit, and the
 * database check is swapped for a failing one.
 */

/** Fixed instant every controllable clock starts at; fake time only. */
const START_INSTANT = new Date('2026-12-18T00:00:00.000Z');

describe('healthz liveness endpoint', () => {
  it('pins the sender silence limit at ten minutes', () => {
    // The expected value comes from the ticket («молчит больше 10 минут»),
    // not from the implementation, so the constant cannot drift silently.
    expect(SENDER_SILENCE_LIMIT_MS).toBe(10 * 60 * 1000);
  });

  it('answers 200 when the database is reachable and the sender ran a cycle recently', async () => {
    const clock = createControllableClock(START_INSTANT);

    await withHarness(async (harness) => {
      // A drain cycle stamps the sender's activity marker at the current
      // fake instant, the same way the production worker does every tick.
      await harness.app.outboxSender.runCycle();

      const response = await harness.app.inject({ method: 'GET', url: '/healthz' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        status: 'ok',
        checks: { database: 'ok', sender: 'ok' },
      });
    }, { clock });
  });

  it('answers 200 when the sender has been silent for exactly the limit', async () => {
    // Contract boundary: "silent MORE than 10 minutes" → 503, so exactly
    // at the limit the sender still counts as alive.
    const clock = createControllableClock(START_INSTANT);

    await withHarness(async (harness) => {
      await harness.app.outboxSender.runCycle();
      clock.advanceBy(SENDER_SILENCE_LIMIT_MS);

      const response = await harness.app.inject({ method: 'GET', url: '/healthz' });

      expect(response.statusCode).toBe(200);
    }, { clock });
  });

  it('answers 503 with the sender-silence reason just past the limit', async () => {
    const clock = createControllableClock(START_INSTANT);

    await withHarness(async (harness) => {
      await harness.app.outboxSender.runCycle();
      clock.advanceBy(SENDER_SILENCE_LIMIT_MS + 1);

      const response = await harness.app.inject({ method: 'GET', url: '/healthz' });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        status: 'unavailable',
        checks: { database: 'ok', sender: 'silent' },
      });
    }, { clock });
  });

  it('treats a sender that never ran as alive until the limit elapses after construction', async () => {
    // Documented semantics (ticket #59): the marker is stamped at sender
    // construction, so a worker that never started stays "alive" only for
    // the startup window — past the limit it reports the same silence the
    // route reports for a dead loop.
    const clock = createControllableClock(START_INSTANT);

    await withHarness(async (harness) => {
      const withinWindow = await harness.app.inject({ method: 'GET', url: '/healthz' });
      expect(withinWindow.statusCode).toBe(200);

      clock.advanceBy(SENDER_SILENCE_LIMIT_MS + 1);

      const pastWindow = await harness.app.inject({ method: 'GET', url: '/healthz' });
      expect(pastWindow.statusCode).toBe(503);
      expect(pastWindow.json()).toEqual({
        status: 'unavailable',
        checks: { database: 'ok', sender: 'silent' },
      });
    }, { clock });
  });

  it('answers 503 with the database reason when the database is unreachable', async () => {
    const clock = createControllableClock(START_INSTANT);

    await withHarness(async (harness) => {
      // The sender is demonstrably active; only the database probe fails,
      // so the reason in the body must be the database one.
      await harness.app.outboxSender.runCycle();

      const response = await harness.app.inject({ method: 'GET', url: '/healthz' });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        status: 'unavailable',
        checks: { database: 'unreachable', sender: 'ok' },
      });
    }, { clock, databaseHealthCheck: () => false });
  });

  it('reports both reasons when the sender is silent and the database is unreachable', async () => {
    const clock = createControllableClock(START_INSTANT);

    await withHarness(async (harness) => {
      await harness.app.outboxSender.runCycle();
      clock.advanceBy(SENDER_SILENCE_LIMIT_MS + 1);

      const response = await harness.app.inject({ method: 'GET', url: '/healthz' });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        status: 'unavailable',
        checks: { database: 'unreachable', sender: 'silent' },
      });
    }, { clock, databaseHealthCheck: () => false });
  });

  it('answers 200 without any authentication, over real HTTP', async () => {
    // The monitor probes anonymously (ticket #59): no identity is seeded
    // (member: null) and the request carries no headers at all.
    const clock = createControllableClock(START_INSTANT);

    await withHarness(async (harness) => {
      const baseUrl = await harness.listen();

      const response = await fetch(`${baseUrl}/healthz`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        status: 'ok',
        checks: { database: 'ok', sender: 'ok' },
      });
    }, { clock, member: null });
  });

  it('answers 503 over real HTTP when the sender has been silent too long', async () => {
    const clock = createControllableClock(START_INSTANT);

    await withHarness(async (harness) => {
      const baseUrl = await harness.listen();

      clock.advanceBy(SENDER_SILENCE_LIMIT_MS + 1);

      const response = await fetch(`${baseUrl}/healthz`);

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        status: 'unavailable',
        checks: { database: 'ok', sender: 'silent' },
      });
    }, { clock, member: null });
  });
});