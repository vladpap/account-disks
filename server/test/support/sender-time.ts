/**
 * Time and wait seams for the sender's limit and retry tests (issue #37).
 *
 * Issue #37 behaviour — pacing gaps between sends and the `retry_after`
 * wait after a Telegram 429 — must be testable without real time
 * (issue #18, Testing Decisions: "clocks are injected; limit and retry
 * tests do not depend on real time"). These helpers pair a clock the test
 * controls with a SenderWait that records every requested pause and moves
 * that clock forward by the same duration, so the sender experiences
 * deterministic fake time and the tests can assert on the exact waits it
 * requested. The harness uses createImmediateSenderWait as its default so
 * tests that do not care about pacing stay fast.
 */
import type { Clock } from '../../src/telegram/clock.js';
import type { SenderWait } from '../../src/telegram/sender-wait.js';

/** A clock the test controls: time only moves when something says so. */
export interface ControllableClock extends Clock {
  /**
   * Moves fake time forward (or back, for a negative duration).
   *
   * @param milliseconds Duration to advance by.
   */
  advanceBy(milliseconds: number): void;
}

/**
 * Creates a clock that starts at startInstant and only moves via
 * advanceBy — the sender never sees real time through it.
 *
 * @param startInstant The instant now() reports first.
 * @returns The controllable clock to inject into the application.
 */
export function createControllableClock(startInstant: Date): ControllableClock {
  let currentMilliseconds = startInstant.getTime();
  return {
    now: () => new Date(currentMilliseconds),
    advanceBy(milliseconds: number): void {
      currentMilliseconds += milliseconds;
    },
  };
}

/** A SenderWait that records every pause it was asked for. */
export interface RecordingSenderWait extends SenderWait {
  /** Every requested pause duration in milliseconds, in call order. */
  readonly requestedPauseMilliseconds: number[];
}

/**
 * Creates a wait that records the requested pause and advances the clock by
 * the same duration, so the sender's pacing and 429 retry waits happen in
 * deterministic fake time and the test can assert on the exact waits.
 *
 * @param clock The controllable clock the sender experiences.
 * @returns The wait to inject into the application.
 */
export function createRecordingSenderWait(clock: ControllableClock): RecordingSenderWait {
  const requestedPauseMilliseconds: number[] = [];
  return {
    requestedPauseMilliseconds,
    async pause(milliseconds: number): Promise<void> {
      requestedPauseMilliseconds.push(milliseconds);
      clock.advanceBy(milliseconds);
    },
  };
}

/**
 * Creates a wait that resolves immediately without consuming time. This is
 * the harness default: tests that do not inject their own wait run without
 * pacing delays, while the pacing behaviour itself is tested with the
 * recording wait above.
 *
 * @returns A SenderWait whose pause is a no-op.
 */
export function createImmediateSenderWait(): SenderWait {
  return {
    async pause(): Promise<void> {
      // No-op on purpose: the harness default must never consume real time.
    },
  };
}