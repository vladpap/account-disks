/**
 * The Telegram client seam (issue #33).
 *
 * Every Telegram interaction of the application goes through this one
 * interface: production runs the grammY implementation
 * (src/telegram/grammy-client.ts), tests substitute an in-memory fake
 * (test/support/fake-telegram-client.ts), so no test ever talks to real
 * Telegram (issue #18, decision #15). The same client serves both the
 * membership check (issue #35) and the outbox sender (issues #36/#37);
 * grammY keeps a single Bot instance for both (ADR 0001, decision #5).
 *
 * The bot is strictly a sender: this interface has no update handling, no
 * commands, and nothing that could start long polling.
 */

/** One message to send to the group chat: a photo file plus one caption line. */
export interface GroupPhotoMessage {
  /**
   * Absolute local path of the photo file. The sender uploads it as
   * multipart from disk (issue #18, decision #9: no external file hosting);
   * the ≤ 10 MB and jpeg/png limits are already enforced at intake (#17).
   */
  photoPath: string;
  /**
   * The single caption line describing the event (decision #5: one message
   * per event, old messages are never edited). Bot API limit: 1024
   * characters; event lines are short by construction.
   */
  caption: string;
}

/** The result of a successfully sent message. */
export interface SentTelegramMessage {
  /**
   * Telegram message id of the sent message; the outbox sender stores it
   * in outbox.telegram_message_id.
   */
  messageId: number;
}

/**
 * Base error for every Telegram client failure.
 *
 * Callers (the membership middleware of issue #35, the outbox sender of
 * issues #36/#37) catch this type instead of grammY's error classes, so
 * the rest of the application never depends on the bot library.
 */
export class TelegramClientError extends Error {
  /**
   * @param message Human-readable explanation; must never contain the bot
   *   token (issue #18, decision #16).
   * @param options Standard Error options, used to attach the underlying
   *   grammY error as `cause`.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'TelegramClientError';
  }
}

/**
 * Telegram answered 429: the caller must wait and retry (issue #37).
 *
 * Carries the Bot API's `retry_after` so the sender can schedule the
 * retry without parsing Telegram responses itself.
 */
export class TelegramRateLimitedError extends TelegramClientError {
  /** Seconds to wait before retrying, from the Bot API `retry_after`. */
  readonly retryAfterSeconds: number;

  /**
   * @param retryAfterSeconds Seconds the Bot API asked to wait.
   */
  constructor(retryAfterSeconds: number) {
    super(`Telegram rate limit hit; retry after ${retryAfterSeconds} seconds`);
    this.name = 'TelegramRateLimitedError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * The Telegram operations the application needs — nothing more.
 *
 * Both methods target the configured group chat (TELEGRAM_GROUP_CHAT_ID);
 * the chat id is deployment configuration, so callers do not pass it and
 * cannot accidentally write to another chat.
 */
export interface TelegramClient {
  /**
   * Checks whether the user is currently a member of the group chat,
   * through the Bot API `getChatMember` call (issue #18, decision #10:
   * membership is checked at the moment of the action, no membership
   * table).
   *
   * @param telegramUserId The user to check.
   * @returns True when the user is a current member (member,
   *   administrator, or creator of the chat); false when the user left or
   *   was kicked.
   * @throws TelegramRateLimitedError when Telegram reports 429; the caller
   *   must treat a failed check as "not a member" (fail closed, issue #18
   *   user story 13) — any thrown error rejects the action.
   */
  isUserInGroupChat(telegramUserId: number): Promise<boolean>;

  /**
   * Sends one photo + caption message to the group chat (decision #5:
   * exactly one message per event; old messages are never edited).
   *
   * @param message The photo file path and the single caption line.
   * @returns The sent message's Telegram id, for outbox.telegram_message_id.
   * @throws TelegramRateLimitedError when Telegram reports 429; the outbox
   *   sender waits `retryAfterSeconds` and retries (issue #37).
   * @throws TelegramClientError for any other API or network failure.
   */
  sendPhotoMessage(message: GroupPhotoMessage): Promise<SentTelegramMessage>;

  /**
   * Sends one caption-only message to the group chat (issue #36).
   *
   * Own-media («свои носители») receipts may carry no photo (issue #25),
   * yet decision #5 still requires exactly one message per event, so the
   * outbox sender delivers photo-less events through this operation.
   *
   * @param caption The single caption line describing the event.
   * @returns The sent message's Telegram id, for outbox.telegram_message_id.
   * @throws TelegramRateLimitedError when Telegram reports 429; the outbox
   *   sender waits `retryAfterSeconds` and retries (issue #37).
   * @throws TelegramClientError for any other API or network failure.
   */
  sendTextMessage(caption: string): Promise<SentTelegramMessage>;
}