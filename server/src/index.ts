import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { createTelegramMemberResolver } from './auth/telegram-member-resolver.js';
import { openDatabase } from './db/client.js';
import { createAppLogger } from './logging/logger.js';
import { isSpaBuildPresent } from './spa/static-serving.js';
import { systemClock } from './telegram/clock.js';
import { readTelegramConfigFromEnvironment } from './telegram/config.js';
import { createGrammyTelegramClient } from './telegram/grammy-client.js';
import { startOutboxSenderWorker } from './telegram/outbox-sender.js';
import { systemSenderWait } from './telegram/sender-wait.js';

/**
 * Production entry point: opens the SQLite database, builds the
 * application, listens for HTTP requests, and runs the outbox sender
 * worker (issue #36) that delivers chat notifications in this same process.
 *
 * Environment:
 * - PORT: HTTP port to listen on (default DEFAULT_PORT).
 * - DATABASE_PATH: SQLite file location (default DEFAULT_DATABASE_PATH,
 *   relative to the working directory; the parent directory is created
 *   if missing).
 * - PHOTO_STORAGE_DIR: root directory the `photos/` tree lives under
 *   (default DEFAULT_PHOTO_STORAGE_DIR, relative to the working
 *   directory; created on first upload).
 * - SPA_DIR: root directory of the built mini app SPA to serve
 *   statically (issue #40, ADR 0001); default
 *   DEFAULT_SPA_DIRECTORY, resolved from this module's location so the
 *   server finds `<repository root>/web/dist` whether it runs from
 *   src/ (tsx) or dist/ (node). When the directory holds no build, the
 *   server logs a warning and serves the API only.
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
 * Default location of the built SPA (issue #40, ADR 0001):
 * `<repository root>/web/dist`, resolved from this module's own directory
 * so the answer does not depend on the working directory — the server
 * runs either from `server/src` (tsx dev) or `server/dist` (node prod),
 * and both sit one level below the repository root.
 */
const SERVER_PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SPA_DIRECTORY = path.join(SERVER_PACKAGE_ROOT, '..', 'web', 'dist');

/**
 * How often the outbox sender worker drains pending rows (issue #36). One
 * second keeps freshly recorded events reaching the chat promptly (issue
 * #18 user story 6). The per-chat and per-group limits of issue #37 are
 * enforced INSIDE the drain cycle (the sender waits out the pacing gaps),
 * so a cycle with many rows runs longer than this interval; the loop then
 * starts the next cycle right after the previous one finished.
 */
const DEFAULT_OUTBOX_SENDER_INTERVAL_MS = 1000;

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

// The data directory (ticket #68): the parent of the SQLite file, so
// the backup job's marker file (last-backup.txt) lives beside the
// database under the same data/ default. The system-status endpoint
// reads the mark from it (domain/backup-mark.ts pins the convention).
const dataDirectory = path.dirname(databasePath);

const { database, close: closeDatabase } = openDatabase(databasePath);

// One grammY Bot instance for the whole process (ADR 0001), strictly a
// sender (issue #18, decision #5): long polling is never started and
// incoming updates are never handled.
const telegramClient = createGrammyTelegramClient({
  botToken: telegramConfiguration.botToken,
  groupChatId: telegramConfiguration.groupChatId,
});

// Identity verification (issue #34) and chat-membership enforcement
// (issue #35): every request carrying the mini app's initData header is
// identified by verifying its signature and freshness, then the resolver
// checks group-chat membership through the SAME Telegram client the outbox
// sender uses (one grammY Bot instance, ADR 0001). The check is live at
// every action — no caching, no membership table (decision #10).
const memberResolver = createTelegramMemberResolver({
  database,
  botToken: telegramConfiguration.botToken,
  clock: systemClock,
  telegramClient,
  logger,
});

// Static SPA serving (issue #40, ADR 0001): one process serves the API
// and the built mini app. A missing or misconfigured build directory is
// not fatal — the server warns and keeps serving the API only, so `dev`
// runs without a web build stay possible.
const spaDirectory = process.env.SPA_DIR ?? DEFAULT_SPA_DIRECTORY;
const serveSpa = isSpaBuildPresent(spaDirectory);
if (!serveSpa) {
  logger.warn(
    { spaDirectory },
    'No built SPA found; serving the API only. Set SPA_DIR to the web build directory.',
  );
}

const app = buildApp({
  database,
  memberResolver,
  photoStorageDirectory: process.env.PHOTO_STORAGE_DIR ?? DEFAULT_PHOTO_STORAGE_DIR,
  dataDirectory,
  telegramClient,
  clock: systemClock,
  logger,
  // Real-time pause seam for the sender's pacing gaps and 429 retry_after
  // waits (issue #37); tests inject a recording wait instead.
  senderWait: systemSenderWait,
  spaDirectory: serveSpa ? spaDirectory : undefined,
});

try {
  await app.listen({ port, host: '0.0.0.0' });
} catch (error) {
  app.log.error({ err: error }, 'Failed to start the server');
  closeDatabase();
  process.exit(1);
}

// The outbox sender worker (issue #36) drains pending notifications in this
// same process (ADR 0001). It drains once immediately — re-sending anything
// left pending by a previous run — and then on every interval, so delivery
// is guaranteed by the database state rather than process memory (decision
// #9). Started only after the server is up, so a listen failure exits before
// any send is attempted.
const outboxSenderWorker = startOutboxSenderWorker(app.outboxSender, {
  intervalMs: DEFAULT_OUTBOX_SENDER_INTERVAL_MS,
  logger,
});

/** Closes the sender worker, the server, and the database, then exits cleanly. */
const shutdown = async (): Promise<void> => {
  // Stop the drain loop first (awaiting any in-flight cycle) so the database
  // is not closed underneath a send.
  await outboxSenderWorker.stop();
  await app.close();
  closeDatabase();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());