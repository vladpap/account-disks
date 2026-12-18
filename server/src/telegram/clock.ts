/**
 * The clock seam (issue #33).
 *
 * The application reads "now" through this injected interface so that the
 * rate-limit and retry behaviour of the outbox sender (issues #36/#37)
 * can be tested against fixed instants instead of real time (issue #18,
 * Testing Decisions: "clocks are injected; limit and retry tests do not
 * depend on real time"). Production uses systemClock; tests inject a
 * controllable clock, the same way memberResolver is substituted.
 */

/** The source of "now" for time-dependent application behaviour. */
export interface Clock {
  /**
   * @returns The current instant. Implementations must not mutate it.
   */
  now(): Date;
}

/** The production clock: the system time. */
export const systemClock: Clock = {
  now: () => new Date(),
};