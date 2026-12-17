import { buildApp } from './app.js';
import { createTelegramMemberResolver } from './auth/telegram-member-resolver.js';
import { openDatabase } from './db/client.js';
import { createAppLogger } from './logging/logger.js';
import { systemClock } from './telegram/clock.js';
import { readTelegramConfigFromEnvironment } from './telegram/config.js';
import { createGrammyTelegramClient } from './telegram/grammy-client.js';

/**
 * Production entry point: opens the SQLite database, builds the
 * application, and listens for HTTP requests.
 *
 * Environment:
 * - PORT: HTTP port to listen on (default DEFAULT_PORT).
 * - DATABASE_PATH: SQLite file location (default DEFAULT_DATABASE_PATH,
 *   relative to the working directory; the parent directory is created
 *   if missing).
 * - PHOTO_STORAGE_DIR: root directory the `photos/` tree lives under
 *   (default DEFAULT_PHOTO_STORAGE_DIR, relative to the working
 *   directory; created on first upload).
 * - TELEGRAM_BOT_TOKEN: bot token from @BotFather; required (issue #33).
 * - TELEGRAM_GROUP_CHAT_ID: id of the group chat the bot posts to and
 *   checks membership in; required (issue #33).
 * - ADMIN_TELEGRAM_ID: Telegram user id of the first administrator; when
 *   set, the database seed creates or promotes that user (src/db/seed.ts).
 * - ADMIN_FIRST_NAME: display name for the seeded administrator
 *   (default «Администратор»).
 */

const DEFAULT_PORT = 3000;
const DEFAULT_DATABASE_PATH = 'data/disks.db';
const DEFAULT_PHOTO_STORAGE_DIR = 'data/photos';

/**
 * Reads the HTTP port from the environment and fails fast with a clear
 * message on anything that is not a valid TCP port, instead of letting
 * Fastify fail cryptically on a NaN port.
 */
function readPortFromEnvironment(): number {
  const rawPort = process.env.PORT ?? String(DEFAULT_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`PORT must be an integer between 1 and 65535, got "${rawPort}"`);
  }
  return port;
}

const port = readPortFromEnvironment();
// Fail fast on missing or malformed Telegram configuration before touching
// the database, consistent with the PORT validation above (issue #33).
const telegramConfiguration = readTelegramConfigFromEnvironment();
const logger = createAppLogger();

const databasePath = process.env.DATABASE_PATH ?? DEFAULT_DATABASE_PATH;

const { database, close: closeDatabase } = openDatabase(databasePath);

// One grammY Bot instance for the whole process (ADR 0001), strictly a
// sender (issue #18, decision #5): long polling is never started and
// incoming updates are never handled.
const telegramClient = createGrammyTelegramClient({
  botToken: telegramConfiguration.botToken,
  groupChatId: telegramConfiguration.groupChatId,
});

// Identity verification (issue #34): every request carrying the mini app's
// initData header is identified by verifying its signature and freshness,
// then upserted into the users directory. Chat-membership enforcement
// arrives with issue #35.
const memberResolver = createTelegramMemberResolver({
  database,
  botToken: telegramConfiguration.botToken,
  clock: systemClock,
});

const app = buildApp({
  database,
  memberResolver,
  photoStorageDirectory: process.env.PHOTO_STORAGE_DIR ?? DEFAULT_PHOTO_STORAGE_DIR,
  telegramClient,
  clock: systemClock,
  logger,
});

try {
  await app.listen({ port, host: '0.0.0.0' });
} catch (error) {
  app.log.error({ err: error }, 'Failed to start the server');
  closeDatabase();
  process.exit(1);
}

/** Closes the server and the database, then exits cleanly. */
const shutdown = async (): Promise<void> => {
  await app.close();
  closeDatabase();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());