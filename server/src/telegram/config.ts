/**
 * Telegram environment configuration (issue #33).
 *
 * The bot token and the group chat id are deployment configuration: the
 * same image must work in the test and production contours, and each
 * contour supplies its own values (issue #18, decision #15; the group chat
 * id is environment configuration, not a table — docs/data-model.md).
 *
 * Following the fail-fast pattern of the PORT validation (src/index.ts)
 * and of ADMIN_TELEGRAM_ID (src/db/seed.ts), a missing or malformed value
 * stops startup with a clear message instead of failing later inside the
 * Telegram calls. The bot token is a secret: failure messages name the
 * variable but never echo the token itself (issue #18, decision #16).
 */

/** Environment variable holding the bot token (from @BotFather). */
export const TELEGRAM_BOT_TOKEN_VARIABLE = 'TELEGRAM_BOT_TOKEN';

/** Environment variable holding the group chat id the bot posts to. */
export const TELEGRAM_GROUP_CHAT_ID_VARIABLE = 'TELEGRAM_GROUP_CHAT_ID';

/** Telegram chat id in the Bot API "@username" form (public chats). */
const GROUP_CHAT_ID_USERNAME_PATTERN = /^@[A-Za-z0-9_]{5,32}$/;

/** A plain integer chat id, possibly negative (groups and supergroups). */
const GROUP_CHAT_ID_INTEGER_PATTERN = /^-?\d+$/;

/** The Telegram configuration the application starts with. */
export interface TelegramConfiguration {
  /** Bot token from @BotFather; a secret, never logged (decision #16). */
  botToken: string;
  /** Chat id of the group the bot sends notifications to and checks membership in. */
  groupChatId: string;
}

/**
 * Reads the Telegram configuration from an environment snapshot.
 *
 * The environment is a parameter (defaulting to process.env) so unit
 * tests can exercise every branch without mutating the real environment.
 *
 * @param env Environment variables to read; defaults to process.env.
 * @returns The validated bot token and group chat id, trimmed of
 *   surrounding whitespace so copy-paste accidents do not break startup.
 * @throws If either variable is missing or blank, or if the group chat id
 *   is neither an integer (possibly negative) nor an "@username" chat id.
 *   Failure messages never contain the bot token.
 */
export function readTelegramConfigFromEnvironment(env: NodeJS.ProcessEnv = process.env): TelegramConfiguration {
  const rawBotToken = env[TELEGRAM_BOT_TOKEN_VARIABLE];
  if (rawBotToken === undefined || rawBotToken.trim() === '') {
    throw new Error(`${TELEGRAM_BOT_TOKEN_VARIABLE} must be set to the bot token from @BotFather`);
  }

  const rawGroupChatId = env[TELEGRAM_GROUP_CHAT_ID_VARIABLE];
  if (rawGroupChatId === undefined || rawGroupChatId.trim() === '') {
    throw new Error(
      `${TELEGRAM_GROUP_CHAT_ID_VARIABLE} must be set to the id of the group chat the bot posts to`,
    );
  }

  const botToken = rawBotToken.trim();
  const groupChatId = rawGroupChatId.trim();
  if (!GROUP_CHAT_ID_INTEGER_PATTERN.test(groupChatId) && !GROUP_CHAT_ID_USERNAME_PATTERN.test(groupChatId)) {
    throw new Error(
      `${TELEGRAM_GROUP_CHAT_ID_VARIABLE} must be a Telegram chat id (an integer, possibly negative) ` +
        `or a username starting with "@", got "${groupChatId}"`,
    );
  }

  return { botToken, groupChatId };
}