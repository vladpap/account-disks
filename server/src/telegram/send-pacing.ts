/**
 * Send pacing for the group chat (issue #37).
 *
 * Telegram's limits (issue #18, decision #9): at most 1 message per second
 * per chat and at most 20 messages per minute per group. The outbox sender
 * consults this pacer before EVERY send attempt — successful or not — so
 * the limits hold even when a drain finds many pending rows at once.
 *
 * The pacer is a small state machine over the instants of past send
 * attempts. It never reads a clock or waits itself: the sender passes the
 * current instant in (from the injected Clock, issue #33), gets the wait
 * duration back, waits it through the injected SenderWait seam (issue
 * #37), and records the attempt instant afterwards. Every participant is
 * injected, so pacing is deterministic under test — no real time, no
 * real Telegram (issue #18, Testing Decisions).
 *
 * Scope note: the TelegramClient is bound to ONE group chat (the chat id
 * is environment configuration, decision #15), so "per chat" and "per
 * group" are the same chat here and one history suffices. If sending to
 * several chats is ever added, the history must be keyed by chat id.
 *
 * Scope note 2: the history lives in the sender's memory and resets on a
 * restart. The first send after a restart therefore carries no gap; the
 * per-second rule still spaces all following sends, and a burst that
 * crosses a restart is covered by Telegram's own 429 handling (the sender
 * waits retry_after and retries, issue #37).
 */

/**
 * Minimum milliseconds between two sends to the same chat
 * (issue #18, decision #9: ≤ 1 message per second per chat).
 */
export const CHAT_MESSAGE_INTERVAL_MS = 1000;

/**
 * Length of the sliding window for the group limit, in milliseconds
 * (issue #18, decision #9: ≤ 20 messages per minute per group).
 */
export const GROUP_MESSAGE_WINDOW_MS = 60 * 1000;

/**
 * Maximum sends allowed inside the window above
 * (issue #18, decision #9: ≤ 20 messages per minute per group). The pacer
 * keeps only this many attempt instants — the oldest of them is exactly
 * the send the next one must stay a full window away from.
 */
export const GROUP_MESSAGES_PER_WINDOW_LIMIT = 20;

/** A pacing gate the sender consults before every send attempt. */
export interface SendPacer {
  /**
   * Computes how long the sender must wait before the next send attempt.
   *
   * @param now The current instant, read from the injected clock.
   * @returns The wait in milliseconds; 0 when the limits already allow an
   *   immediate send.
   */
  waitMillisecondsBeforeNextSend(now: Date): number;
  /**
   * Records that a send was attempted at the given instant. Every attempt
   * counts, successful or not: Telegram sees the request either way, so
   * pacing the failed attempts too is the conservative, limit-safe rule.
   *
   * @param attemptedAt The instant the send was attempted.
   */
  recordSendAttempt(attemptedAt: Date): void;
}

/**
 * Creates a send pacer enforcing the Telegram chat limits: one message per
 * second per chat and twenty per minute per group (issue #18, decision #9).
 *
 * The pacer starts with an empty history, so the first send never waits.
 * Every recorded attempt pushes the next send at least one second further
 * out; once twenty attempts are on record, the next one must also stay a
 * full minute away from the oldest of those twenty, which keeps every
 * 60-second window at twenty sends or fewer.
 *
 * @returns A fresh SendPacer for one sender instance.
 */
export function createSendPacer(): SendPacer {
  /**
   * Instants of the most recent send attempts, ascending and capped at
   * GROUP_MESSAGES_PER_WINDOW_LIMIT entries: the per-second rule reads
   * the last entry, the per-minute rule reads the first.
   */
  const attemptTimesMs: number[] = [];

  return {
    waitMillisecondsBeforeNextSend(now: Date): number {
      const nowMs = now.getTime();
      let waitMs = 0;

      // Per-second chat limit: the next send must be at least one second
      // after the most recent attempt.
      const lastAttemptMs = attemptTimesMs[attemptTimesMs.length - 1];
      if (lastAttemptMs !== undefined) {
        waitMs = Math.max(waitMs, lastAttemptMs + CHAT_MESSAGE_INTERVAL_MS - nowMs);
      }

      // Per-minute group limit: with the window full, the next send (the
      // 21st of the streak) must be a full window past the oldest of the
      // twenty recorded attempts.
      if (attemptTimesMs.length >= GROUP_MESSAGES_PER_WINDOW_LIMIT) {
        const oldestAttemptMs = attemptTimesMs[0];
        if (oldestAttemptMs !== undefined) {
          waitMs = Math.max(waitMs, oldestAttemptMs + GROUP_MESSAGE_WINDOW_MS - nowMs);
        }
      }

      return Math.max(0, waitMs);
    },
    recordSendAttempt(attemptedAt: Date): void {
      attemptTimesMs.push(attemptedAt.getTime());
      // Cap the history at the window size: entries older than the most
      // recent twenty can never bind the next send, and an unbounded list
      // would grow forever in a long-running process.
      if (attemptTimesMs.length > GROUP_MESSAGES_PER_WINDOW_LIMIT) {
        attemptTimesMs.shift();
      }
    },
  };
}