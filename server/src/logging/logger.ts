/**
 * Structured application logging (issue #33).
 *
 * The server logs JSON lines through pino (issue #18, decision #16):
 * production writes them to stdout, tests can point the logger at any
 * writable stream. The bot token and the mini app's initData are secrets
 * and must NEVER reach a log line, so the logger is created with pino
 * redaction paths covering every shape those secrets travel in.
 *
 * Redaction convention: put secrets under the key names listed in
 * REDACTED_LOG_PATHS, at the top level or one level below it; do not log
 * whole configuration objects that nest secrets deeper.
 */
import pino, { type Logger } from 'pino';
import { INIT_DATA_HEADER_NAME } from '../telegram/init-data.js';

/** Default pino level for the application logger. */
export const DEFAULT_LOG_LEVEL = 'info';

/** Placeholder written in place of a redacted secret value. */
export const REDACTED_VALUE = '[REDACTED]';

/**
 * Object paths pino replaces with REDACTED_VALUE before writing a line.
 *
 * - `botToken` / `*.botToken`: the bot token under the key names the
 *   configuration and the Telegram client use (issue #18, decision #16).
 * - `initData` / `*.initData`: the mini app session data, which issue #34
 *   receives on requests and must never echo into logs.
 * - `req.query.initData`, `req.headers.initdata`, `req.headers.initData`:
 *   the request-log shapes Fastify writes; Node lowercases header names,
 *   so both spellings are redacted.
 * - `req.headers.<INIT_DATA_HEADER_NAME>`: the header the mini app carries
 *   its initData in (issue #34). Fastify's default request serializer does
 *   not log headers — the leak it does log is req.url — but the header is
 *   redacted anyway so no future log shape can expose the session.
 * - `req.headers.authorization`: a conventional bearer-credential carrier.
 *
 * Paths are case sensitive (pino semantics); the header name constant is
 * lowercase, matching how Node exposes request headers.
 */
export const REDACTED_LOG_PATHS: readonly string[] = [
  'botToken',
  '*.botToken',
  'initData',
  '*.initData',
  'req.query.initData',
  'req.headers.initdata',
  'req.headers.initData',
  `req.headers.${INIT_DATA_HEADER_NAME}`,
  'req.headers.authorization',
];

/** Options for createAppLogger. */
export interface AppLoggerOptions {
  /**
   * Stream the JSON lines are written to; defaults to process.stdout so
   * production output lands on stdout. Tests pass a collecting stream.
   */
  destination?: NodeJS.WritableStream;
  /** Pino level name; defaults to DEFAULT_LOG_LEVEL. */
  level?: string;
}

/**
 * Creates the application logger: JSON lines, secrets redacted.
 *
 * @param options Destination stream and level; both have production-safe
 *   defaults (process.stdout, DEFAULT_LOG_LEVEL).
 * @returns A pino logger ready to be handed to Fastify or used directly.
 */
export function createAppLogger(options: AppLoggerOptions = {}): Logger {
  return pino(
    {
      level: options.level ?? DEFAULT_LOG_LEVEL,
      redact: { paths: [...REDACTED_LOG_PATHS], censor: REDACTED_VALUE },
    },
    options.destination ?? process.stdout,
  );
}