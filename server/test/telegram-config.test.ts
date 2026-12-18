/**
 * Unit tests for the Telegram environment configuration (issue #33).
 *
 * The bot token and the group chat id are deployment configuration read
 * from the environment (issue #18, decision #15); the same image must work
 * in the test and production contours. The reader fails fast with a clear
 * message, following the PORT validation pattern, and never echoes the bot
 * token in an error message (issue #18, decision #16).
 */
import { describe, expect, it } from 'vitest';
import {
  TELEGRAM_BOT_TOKEN_VARIABLE,
  TELEGRAM_GROUP_CHAT_ID_VARIABLE,
  readTelegramConfigFromEnvironment,
} from '../src/telegram/config.js';

/** A syntactically plausible but fake bot token for tests. */
const FAKE_BOT_TOKEN = '123456:TEST-fake-token-for-unit-tests';

/** A group chat id shaped like a real Telegram group (negative integer). */
const GROUP_CHAT_ID = '-1001234567890';

/** Builds a minimal valid environment for the config reader. */
function validEnvironment(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    [TELEGRAM_BOT_TOKEN_VARIABLE]: FAKE_BOT_TOKEN,
    [TELEGRAM_GROUP_CHAT_ID_VARIABLE]: GROUP_CHAT_ID,
    ...overrides,
  };
}

describe('readTelegramConfigFromEnvironment (issue #33)', () => {
  it('returns the bot token and group chat id from the environment', () => {
    const config = readTelegramConfigFromEnvironment(validEnvironment());
    expect(config).toEqual({ botToken: FAKE_BOT_TOKEN, groupChatId: GROUP_CHAT_ID });
  });

  it('trims surrounding whitespace so copy-paste accidents do not break startup', () => {
    const config = readTelegramConfigFromEnvironment(
      validEnvironment({
        [TELEGRAM_BOT_TOKEN_VARIABLE]: `  ${FAKE_BOT_TOKEN}  `,
        [TELEGRAM_GROUP_CHAT_ID_VARIABLE]: ` ${GROUP_CHAT_ID} `,
      }),
    );
    expect(config).toEqual({ botToken: FAKE_BOT_TOKEN, groupChatId: GROUP_CHAT_ID });
  });

  it('accepts a plain negative integer chat id for a regular group', () => {
    const config = readTelegramConfigFromEnvironment(
      validEnvironment({ [TELEGRAM_GROUP_CHAT_ID_VARIABLE]: '-123456789' }),
    );
    expect(config.groupChatId).toBe('-123456789');
  });

  it('accepts a chat id in the @username form allowed by the Bot API', () => {
    const config = readTelegramConfigFromEnvironment(
      validEnvironment({ [TELEGRAM_GROUP_CHAT_ID_VARIABLE]: '@media_tracking_chat' }),
    );
    expect(config.groupChatId).toBe('@media_tracking_chat');
  });

  it('fails fast when the bot token variable is missing', () => {
    const environment = validEnvironment();
    delete environment[TELEGRAM_BOT_TOKEN_VARIABLE];
    expect(() => readTelegramConfigFromEnvironment(environment)).toThrow(
      new RegExp(`${TELEGRAM_BOT_TOKEN_VARIABLE} .*must be set`),
    );
  });

  it('fails fast when the bot token variable is empty or whitespace', () => {
    expect(() =>
      readTelegramConfigFromEnvironment(validEnvironment({ [TELEGRAM_BOT_TOKEN_VARIABLE]: '' })),
    ).toThrow(/must be set/);
    expect(() =>
      readTelegramConfigFromEnvironment(validEnvironment({ [TELEGRAM_BOT_TOKEN_VARIABLE]: '   ' })),
    ).toThrow(/must be set/);
  });

  it('fails fast when the group chat id variable is missing', () => {
    const environment = validEnvironment();
    delete environment[TELEGRAM_GROUP_CHAT_ID_VARIABLE];
    expect(() => readTelegramConfigFromEnvironment(environment)).toThrow(
      new RegExp(`${TELEGRAM_GROUP_CHAT_ID_VARIABLE} .*must be set`),
    );
  });

  it('fails fast when the group chat id is not an integer or an @username', () => {
    expect(() =>
      readTelegramConfigFromEnvironment(validEnvironment({ [TELEGRAM_GROUP_CHAT_ID_VARIABLE]: 'not-a-chat-id' })),
    ).toThrow(/must be a Telegram chat id/);
    expect(() =>
      readTelegramConfigFromEnvironment(validEnvironment({ [TELEGRAM_GROUP_CHAT_ID_VARIABLE]: '12.5' })),
    ).toThrow(/must be a Telegram chat id/);
  });

  it('never echoes the bot token in a failure message', () => {
    // The chat id is not a secret and may appear in the message; the token
    // must never leak into an error text (issue #18, decision #16).
    let caughtMessage: string | null = null;
    try {
      readTelegramConfigFromEnvironment(validEnvironment({ [TELEGRAM_GROUP_CHAT_ID_VARIABLE]: 'broken' }));
    } catch (error) {
      caughtMessage = error instanceof Error ? error.message : String(error);
    }
    expect(caughtMessage).not.toBeNull();
    expect(caughtMessage).not.toContain(FAKE_BOT_TOKEN);
    expect(caughtMessage).toContain('broken');
  });
});