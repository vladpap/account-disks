/**
 * Production Telegram client on top of grammY (issue #33).
 *
 * Sender-only per issue #18 (decision #5): exactly one Bot instance is
 * constructed for the process (ADR 0001) and never launched — no long
 * polling, no update handlers, no bot commands. The same instance serves
 * the membership check (issue #35) and the outbox sender (issues #36/#37).
 *
 * Token safety (issue #18, decision #16): the Bot API request URL carries
 * the bot token, so grammY keeps it out of error messages unless its
 * `sensitiveLogs` option is enabled — this client never enables it. Every
 * grammY failure is mapped onto the library-free error hierarchy of
 * ./client.ts, so the rest of the application never imports grammY.
 *
 * Request bound (issue #69): every Bot API call is wrapped with a fetch
 * timeout, so an unreachable Telegram fails as TelegramClientError instead
 * of hanging the caller forever.
 */
import { Bot, GrammyError, HttpError as GrammyHttpError, InputFile, type ApiClientOptions } from 'grammy';
import {
  TelegramClientError,
  TelegramRateLimitedError,
  type GroupPhotoMessage,
  type SentTelegramMessage,
  type TelegramClient,
} from './client.js';

/** Bot API error code for "Too Many Requests". */
const RATE_LIMIT_ERROR_CODE = 429;

/**
 * Wait used when Telegram sends a 429 without a retry_after value.
 * The Bot API normally includes retry_after; this is the safety net.
 */
const DEFAULT_RATE_LIMIT_RETRY_AFTER_SECONDS = 5;

/**
 * Upper bound for a single Bot API request (issue #69).
 *
 * Telegram normally answers in well under two seconds; fifteen seconds is
 * generous headroom for slow networks. Without this bound a network black
 * hole (DNS resolves, TCP connections never establish) makes every call
 * hang forever: fetch has no default timeout, the membership check would
 * suspend instead of failing closed (issue #18, story 13), and the outbox
 * worker's in-flight cycle — which stop() awaits — would stall shutdown.
 * With the bound, an unreachable Telegram becomes a TelegramClientError:
 * the resolver rejects the action (fail closed) and the sender leaves the
 * row pending for a later attempt.
 */
const TELEGRAM_API_REQUEST_TIMEOUT_MS = 15_000;

/**
 * getChatMember statuses that mean the user is in the chat.
 *
 * 'restricted' counts as membership: Bot API keeps restricted users in the
 * member list — the restriction limits what they may do in the chat, not
 * whether they belong to it (issue #18, decision #10).
 */
const IN_CHAT_STATUSES: ReadonlySet<string> = new Set(['creator', 'administrator', 'member', 'restricted']);

/** Options for createGrammyTelegramClient. */
export interface GrammyTelegramClientOptions {
  /** Bot token from @BotFather; a secret, never logged (decision #16). */
  botToken: string;
  /** Chat id of the group the bot posts to and checks membership in. */
  groupChatId: string;
  /**
   * Advanced options for the underlying grammY API client. Production
   * leaves this unset; contract tests inject a fake `fetch` here so no
   * test reaches real Telegram (decision #15). Whatever fetch arrives
   * here is wrapped with the request timeout below.
   */
  apiClientOptions?: ApiClientOptions;
  /**
   * Per-request timeout in milliseconds (issue #69). Defaults to
   * TELEGRAM_API_REQUEST_TIMEOUT_MS; timeout tests inject a short value.
   */
  requestTimeoutMs?: number;
}

/**
 * Wraps a fetch implementation so every Bot API request aborts after
 * `timeoutMs` (issue #69).
 *
 * The abort signal travels with the request, so the underlying fetch is
 * cancelled instead of leaking; a fetch that already carries a signal of
 * its own gets both combined. A hung request surfaces as a cancellation
 * error — AbortSignal.timeout aborts with a TimeoutError DOMException —
 * which toTelegramClientError maps onto TelegramClientError; callers keep
 * their existing fail-closed and retry semantics (issue #18, stories 13
 * and 17).
 *
 * @param underlyingFetch The fetch grammy would call (real or injected).
 * @param timeoutMs Per-request bound in milliseconds.
 * @returns A fetch with the same signature and the timeout applied.
 */
function createBoundedFetch(
  underlyingFetch: typeof fetch,
  timeoutMs: number,
): typeof fetch {
  return (input, init) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const existingSignal = init?.signal;
    const signal =
      existingSignal == null ? timeoutSignal : AbortSignal.any([existingSignal, timeoutSignal]);
    return underlyingFetch(input, { ...init, signal });
  };
}

/**
 * Creates the production TelegramClient on one grammY Bot instance.
 *
 * Constructing the Bot performs no network activity; polling is started by
 * nobody, ever (decision #5). Both operations target the configured group
 * chat, so callers cannot write to another chat by accident.
 *
 * @param options Bot token, group chat id, optional advanced grammY
 *   client options (test seam), and an optional per-request timeout
 *   override (issue #69; tests inject a short value).
 * @returns A TelegramClient whose failures are TelegramClientError
 *   instances (TelegramRateLimitedError for 429).
 */
export function createGrammyTelegramClient(options: GrammyTelegramClientOptions): TelegramClient {
  // Issue #69: every request is bounded, including the fetch injected by
  // contract tests — the wrapper is transparent for fetches that answer.
  const requestTimeoutMs = options.requestTimeoutMs ?? TELEGRAM_API_REQUEST_TIMEOUT_MS;
  const boundedFetch = createBoundedFetch(
    options.apiClientOptions?.fetch ?? globalThis.fetch,
    requestTimeoutMs,
  );
  const bot = new Bot(options.botToken, {
    client: { ...options.apiClientOptions, fetch: boundedFetch },
  });

  return {
    async isUserInGroupChat(telegramUserId: number): Promise<boolean> {
      try {
        const member = await bot.api.getChatMember(options.groupChatId, telegramUserId);
        return IN_CHAT_STATUSES.has(member.status);
      } catch (error) {
        throw toTelegramClientError(error);
      }
    },

    async sendPhotoMessage(message: GroupPhotoMessage): Promise<SentTelegramMessage> {
      try {
        // The photo travels multipart from its local path (decision #9);
        // InputFile reads the file when the call is made. The caption is
        // the single event line (decision #5).
        const sentMessage = await bot.api.sendPhoto(
          options.groupChatId,
          new InputFile(message.photoPath),
          { caption: message.caption },
        );
        return { messageId: sentMessage.message_id };
      } catch (error) {
        throw toTelegramClientError(error);
      }
    },

    async sendTextMessage(caption: string): Promise<SentTelegramMessage> {
      try {
        // Photo-less events («свои носители» without a photo, issue #25)
        // still need their one message per event (decision #5), so the
        // caption travels alone through the Bot API sendMessage call.
        const sentMessage = await bot.api.sendMessage(options.groupChatId, caption);
        return { messageId: sentMessage.message_id };
      } catch (error) {
        throw toTelegramClientError(error);
      }
    },
  };
}

/**
 * Maps a grammY failure onto the library-free TelegramClientError hierarchy.
 *
 * The client methods apply this to every failure, so callers (#35, #36,
 * #37) catch our error types and never grammY's. Messages carry only the
 * method name and Telegram's own description — never the request URL,
 * which is the only place the bot token appears (decision #16).
 *
 * @param error The caught value from a grammY API call.
 * @returns TelegramRateLimitedError for a 429 (with retry_after when
 *   Telegram provided it), TelegramClientError for anything else.
 */
function toTelegramClientError(error: unknown): TelegramClientError {
  if (error instanceof GrammyError && error.error_code === RATE_LIMIT_ERROR_CODE) {
    const retryAfterSeconds = error.parameters.retry_after;
    return new TelegramRateLimitedError(
      typeof retryAfterSeconds === 'number' ? retryAfterSeconds : DEFAULT_RATE_LIMIT_RETRY_AFTER_SECONDS,
    );
  }
  if (error instanceof GrammyError) {
    return new TelegramClientError(
      `Telegram API call '${error.method}' failed: ${error.description}`,
      { cause: error },
    );
  }
  // Issue #69: a request that exceeded the bound is aborted by
  // createBoundedFetch. The abort can surface directly, or wrapped inside
  // grammY's HttpError — which carries the underlying fetch failure in its
  // `.error` property, not the standard `.cause` — so both shapes are
  // checked and named as a timeout; logs then distinguish it from an
  // unexpected failure. The message carries no request URL and no token
  // (decision #16).
  const underlyingFailure =
    error instanceof GrammyHttpError
      ? error.error
      : error instanceof Error
        ? error.cause
        : undefined;
  if (isCancellationError(error) || isCancellationError(underlyingFailure)) {
    return new TelegramClientError('Telegram API request timed out', { cause: error });
  }
  if (error instanceof GrammyHttpError) {
    return new TelegramClientError(`Telegram API request failed: ${error.message}`, { cause: error });
  }
  return new TelegramClientError('Unexpected Telegram client failure', { cause: error });
}

/**
 * Tests whether a caught fetch failure represents a cancelled request
 * (issue #69).
 *
 * The bounded fetch aborts via AbortSignal.timeout, which rejects with a
 * TimeoutError DOMException; a manual AbortController.abort() rejects with
 * an AbortError. Both are the DOM shapes of "the request was cut short
 * before it completed", so both classify as a timeout — the call did not
 * fail with a Telegram API error, the request bound ended it.
 *
 * @param value The caught value to classify.
 * @returns True when the value is an Error named AbortError or TimeoutError.
 */
function isCancellationError(value: unknown): boolean {
  return (
    value instanceof Error &&
    (value.name === 'AbortError' || value.name === 'TimeoutError')
  );
}
