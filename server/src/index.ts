import { buildApp } from './app.js';
import { openDatabase } from './db/client.js';

/**
 * Production entry point: opens the SQLite database, builds the
 * application, and listens for HTTP requests.
 *
 * Environment:
 * - PORT: HTTP port to listen on (default 3000).
 * - DATABASE_PATH: SQLite file location (default data/disks.db, relative
 *   to the working directory; the parent directory is created if missing).
 */

const port = Number(process.env.PORT ?? 3000);
const databasePath = process.env.DATABASE_PATH ?? 'data/disks.db';

const { database, close: closeDatabase } = openDatabase(databasePath);

const app = buildApp({
  database,
  // Identity verification (Telegram initData + chat membership) arrives with
  // the Telegram-integration slice; until then no request resolves a member,
  // so protected routes answer 401 and public routes keep working.
  memberResolver: () => null,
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