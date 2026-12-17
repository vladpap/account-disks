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
 * Creates a send pacer enforcing the per-chat one-second limit.
 *
 * The pacer starts with an empty history, so the first send never waits;
 * each recorded attempt then pushes the next allowed send one second
 * further out.
 *
 * @returns A fresh SendPacer for one sender instance.
 */
export function createSendPacer(): SendPacer {
  /** Instants of past send attempts, ascending; only the last matters here. */
  const attemptTimesMs: number[] = [];

  return {
    waitMillisecondsBeforeNextSend(now: Date): number {
      const lastAttemptMs = attemptTimesMs[attemptTimesMs.length - 1];
      if (lastAttemptMs === undefined) {
        return 0;
      }
      const earliestAllowedMs = lastAttemptMs + CHAT_MESSAGE_INTERVAL_MS;
      return Math.max(0, earliestAllowedMs - now.getTime());
    },
    recordSendAttempt(attemptedAt: Date): void {
      attemptTimesMs.push(attemptedAt.getTime());
    },
  };
}