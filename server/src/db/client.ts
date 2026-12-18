import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { BetterSQLite3Database, BetterSQLiteTransaction } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { ExtractTablesWithRelations } from 'drizzle-orm/relations';
import * as schema from './schema.js';
import { seedFirstAdministrator } from './seed.js';

/** Drizzle database instance typed with the full schema. */
export type AppDatabase = BetterSQLite3Database<typeof schema>;

/**
 * A database handle queries can run on: either the full instance or the
 * transaction scope drizzle hands to a transaction callback. Domain
 * helpers that must run inside the intake transaction accept this type so
 * the same function serves both contexts without casts.
 */
export type TransactionScope = BetterSQLiteTransaction<
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>;

/** An opened database plus the handles needed to inspect and close it. */
export interface OpenedDatabase {
  /** Drizzle instance used by application code. */
  database: AppDatabase;
  /** Underlying better-sqlite3 connection, for pragmas and low-level queries. */
  sqlite: Database.Database;
  /** Closes the underlying connection. */
  close(): void;
}

/**
 * Folder with generated SQL migrations, resolved relative to this module so
 * it works from src/ (tsx, vitest) and from dist/ (built output) alike.
 */
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

/**
 * Opens a SQLite database file and prepares it for application use.
 *
 * The file is created if missing; its parent directory is created too.
 * WAL journal mode is enabled (ADR 0001: one writer at a time, trivial
 * file-based backups) and foreign keys are enforced. All pending
 * migrations from drizzle/ are applied, then the one-shot first-
 * administrator seed runs (ADMIN_TELEGRAM_ID / ADMIN_FIRST_NAME environment
 * variables; see src/db/seed.ts), before the instance is returned.
 *
 * @param databasePath Path to the SQLite file.
 * @returns The Drizzle instance, the raw connection, and a close function.
 */
export function openDatabase(databasePath: string): OpenedDatabase {
  mkdirSync(path.dirname(databasePath), { recursive: true });

  const sqlite = new Database(databasePath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');

  const database = drizzle(sqlite, { schema });
  migrate(database, { migrationsFolder });
  seedFirstAdministrator(database);

  return {
    database,
    sqlite,
    close: () => sqlite.close(),
  };
}