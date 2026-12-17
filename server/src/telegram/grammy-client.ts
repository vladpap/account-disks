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
   * test reaches real Telegram (decision #15).
   */
  apiClientOptions?: ApiClientOptions;
}

/**
 * Creates the production TelegramClient on one grammY Bot instance.
 *
 * Constructing the Bot performs no network activity; polling is started by
 * nobody, ever (decision #5). Both operations target the configured group
 * chat, so callers cannot write to another chat by accident.
 *
 * @param options Bot token, group chat id, and optional advanced grammY
 *   client options (test seam only).
 * @returns A TelegramClient whose failures are TelegramClientError
 *   instances (TelegramRateLimitedError for 429).
 */
export function createGrammyTelegramClient(options: GrammyTelegramClientOptions): TelegramClient {
  const bot = new Bot(options.botToken, { client: options.apiClientOptions });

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
  if (error instanceof GrammyHttpError) {
    return new TelegramClientError(`Telegram API request failed: ${error.message}`, { cause: error });
  }
  return new TelegramClientError('Unexpected Telegram client failure', { cause: error });
}