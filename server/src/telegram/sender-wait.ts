/**
 * The sender's wait seam (issue #37).
 *
 * The outbox sender must pause for measured durations — the pacing gap
 * between two sends and the `retry_after` of a Telegram 429 — without
 * depending on real time in tests (issue #18, Testing Decisions: "clocks
 * are injected; limit and retry tests do not depend on real time").
 * Production runs systemSenderWait (a real setTimeout-based pause); tests
 * inject a wait that records the requested pause and advances the injected
 * clock instead, so pacing and retry behaviour stays deterministic.
 *
 * The seam sits next to the Clock (issue #33): the clock tells the sender
 * what time it is, this interface lets it wait without owning a timer.
 */

/** A pause operation the sender uses instead of its own timer. */
export interface SenderWait {
  /**
   * Pauses the sender for the given duration.
   *
   * @param milliseconds Duration to wait; always positive — the sender
   *   skips pauses of zero or less.
   * @returns Resolves once the duration has passed.
   */
  pause(milliseconds: number): Promise<void>;
}

/** The production wait: a real setTimeout-based pause. */
export const systemSenderWait: SenderWait = {
  async pause(milliseconds: number): Promise<void> {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, milliseconds);
    });
  },
};