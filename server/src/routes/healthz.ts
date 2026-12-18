import { sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppDatabase } from '../db/client.js';
import type { Clock } from '../telegram/clock.js';
import type { OutboxSender } from '../telegram/outbox-sender.js';

/**
 * The sender-silence limit of the /healthz liveness contract (ticket #59,
 * spec #21 decision #16: «503, когда бот молчит больше 10 минут»). The
 * sender counts as silent only when it has been silent STRICTLY MORE than
 * this long — exactly at the limit it is still alive. Exported so the
 * integration tests drive the boundary with the same number the route
 * uses, instead of a second magic number.
 */
export const SENDER_SILENCE_LIMIT_MS = 10 * 60 * 1000;

/**
 * The database-reachability probe behind /healthz: returns true while the
 * database answers, false when it does not. The production check is a
 * cheap `SELECT 1` through the injected Drizzle database; tests substitute
 * a failing check to exercise the 503 contract without breaking the real
 * database the rest of the application uses.
 */
export type DatabaseHealthCheck = () => boolean;

/**
 * Builds the production database probe: one trivial SELECT that throws
 * when the database is unusable (closed file, corruption, lock). The throw
 * is caught here so the route only ever sees a boolean.
 *
 * @param database The database every other route queries.
 * @returns The probe to hand to registerHealthzRoute.
 */
export function createDatabaseHealthCheck(database: AppDatabase): DatabaseHealthCheck {
  return () => {
    try {
      database.get(sql`SELECT 1`);
      return true;
    } catch {
      // Unreachable is a liveness verdict, not an error to propagate: the
      // monitor reads the 503 body, the application keeps serving.
      return false;
    }
  };
}

/** What one /healthz check found, per subsystem, in machine-readable form. */
export interface HealthzChecks {
  /** 'ok' while the database probe answers; 'unreachable' when it does not. */
  database: 'ok' | 'unreachable';
  /** 'ok' while the sender ran within the limit; 'silent' when it did not. */
  sender: 'ok' | 'silent';
}

/**
 * The /healthz response body: a stable shape for the external monitor
 * (ticket #65 consumes it). `status` is 'ok' only when every check is 'ok';
 * a 503 body names the failed checks so the monitor can tell why the
 * system is not alive without any other signal.
 */
export interface HealthzBody {
  status: 'ok' | 'unavailable';
  checks: HealthzChecks;
}

/** Everything the /healthz route needs beyond the Fastify instance. */
export interface HealthzRouteDependencies {
  /** Database reachability probe; see DatabaseHealthCheck. */
  databaseCheck: DatabaseHealthCheck;
  /**
   * The outbox sender whose activity marker decides sender liveness; the
   * worker ticks about every second regardless of outbox content, so a
   * recently stamped marker means the drain loop is running.
   */
  sender: OutboxSender;
  /** Source of "now" for the silence comparison (issue #33). */
  clock: Clock;
}

/**
 * Registers the liveness endpoint (ticket #59, spec #21 decision #16).
 *
 * The endpoint is public, like /health: the heartbeat monitor probes it
 * anonymously, so it must never require Telegram identity. It answers
 * 200 while the system is alive — the database reachable AND the sender
 * active within SENDER_SILENCE_LIMIT_MS — and 503 otherwise, with a body
 * naming the failed checks ({ status, checks }).
 *
 * @param app The Fastify instance to register the route on.
 * @param dependencies The database probe, the sender, and the clock.
 */
export function registerHealthzRoute(
  app: FastifyInstance,
  dependencies: HealthzRouteDependencies,
): void {
  app.get('/healthz', async (_request, reply: FastifyReply) => {
    const databaseReachable = dependencies.databaseCheck();

    // Silence is measured from the sender's last activity marker, stamped
    // from the injected clock on every drain cycle (the production worker
    // ticks about every second even with an empty outbox). Strictly MORE
    // than the limit counts as silent; exactly at the limit stays alive.
    const silenceElapsedMs =
      dependencies.clock.now().getTime() - dependencies.sender.getLastActivityAt().getTime();
    const senderActive = silenceElapsedMs <= SENDER_SILENCE_LIMIT_MS;

    const checks: HealthzChecks = {
      database: databaseReachable ? 'ok' : 'unreachable',
      sender: senderActive ? 'ok' : 'silent',
    };
    const alive = databaseReachable && senderActive;

    const body: HealthzBody = {
      status: alive ? 'ok' : 'unavailable',
      checks,
    };
    return reply.code(alive ? 200 : 503).send(body);
  });
}