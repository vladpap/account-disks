/**
 * Unit tests for the application logger (issue #33).
 *
 * The server logs structured JSON through pino (issue #18, decision #16),
 * and the bot token plus the mini app's initData must NEVER reach a log
 * line. These tests drive the logger through its output stream — the
 * public seam — and assert both the redaction and that ordinary fields
 * still pass through untouched.
 */
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from 'pino';
import { DEFAULT_LOG_LEVEL, REDACTED_VALUE, createAppLogger } from '../src/logging/logger.js';
import { INIT_DATA_HEADER_NAME } from '../src/telegram/init-data.js';

/** Secrets used by the tests; their values must never appear in output. */
const FAKE_BOT_TOKEN = '123456:TEST-secret-token-that-must-not-leak';
const FAKE_INIT_DATA = 'user=%7B%22id%22%3A1%7D&hash=secret-hash';

/** A writable stream that collects everything written to it, line by line. */
class CollectingStream extends Writable {
  readonly writtenChunks: string[] = [];

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.writtenChunks.push(chunk.toString());
    callback();
  }

  /** All collected output as one string. */
  allText(): string {
    return this.writtenChunks.join('');
  }

  /** The collected output parsed as one JSON log line per entry. */
  parsedLines(): Record<string, unknown>[] {
    return this.writtenChunks
      .flatMap((chunk) => chunk.split('\n'))
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }
}

/** Creates a logger writing into a fresh collecting stream. */
function createCapturingLogger(options: { level?: string } = {}): { logger: Logger; stream: CollectingStream } {
  const stream = new CollectingStream();
  const logger = createAppLogger({ destination: stream, level: options.level });
  return { logger, stream };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createAppLogger (issue #33)', () => {
  it('writes log lines as JSON to the destination', () => {
    const { logger, stream } = createCapturingLogger();
    logger.info({ telegramUserId: 47110001 }, 'membership checked');

    const [line] = stream.parsedLines();
    expect(line).toBeDefined();
    expect(line!['msg']).toBe('membership checked');
    expect(line!['telegramUserId']).toBe(47110001);
    expect(line!['level']).toBe(30);
  });

  it('writes JSON to process.stdout by default', () => {
    const writeSpy = vi.spyOn(process.stdout, 'write');
    const logger = createAppLogger();
    logger.info({ note: 'stdout check' }, 'default destination');

    const writtenText = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    expect(writtenText).toContain('default destination');
    expect(writtenText).toContain('"note":"stdout check"');
  });

  it('respects the default log level and suppresses debug lines below it', () => {
    const { logger, stream } = createCapturingLogger();
    expect(DEFAULT_LOG_LEVEL).toBe('info');
    logger.debug({ detail: 'noisy' }, 'debug line');
    logger.info({ detail: 'kept' }, 'info line');

    const messages = stream.parsedLines().map((line) => line['msg']);
    expect(messages).toEqual(['info line']);
  });

  it('redacts the bot token passed as a top-level field', () => {
    const { logger, stream } = createCapturingLogger();
    logger.info({ botToken: FAKE_BOT_TOKEN }, 'telegram client configured');

    const text = stream.allText();
    expect(text).not.toContain(FAKE_BOT_TOKEN);
    expect(text).toContain(REDACTED_VALUE);
    expect(stream.parsedLines()[0]!['botToken']).toBe(REDACTED_VALUE);
  });

  it('redacts the bot token nested under a configuration object', () => {
    const { logger, stream } = createCapturingLogger();
    logger.info({ telegram: { botToken: FAKE_BOT_TOKEN, groupChatId: '-1001234567890' } }, 'config dump');

    const text = stream.allText();
    expect(text).not.toContain(FAKE_BOT_TOKEN);
    // The chat id is not a secret and must stay visible for debugging.
    expect(text).toContain('-1001234567890');
  });

  it('redacts initData at the top level and in the request-log shapes', () => {
    const { logger, stream } = createCapturingLogger();
    logger.info({ initData: FAKE_INIT_DATA }, 'init data received');
    logger.info({ req: { query: { initData: FAKE_INIT_DATA } } }, 'request with query');
    logger.info({ req: { headers: { initdata: FAKE_INIT_DATA } } }, 'request with header');

    const text = stream.allText();
    expect(text).not.toContain(FAKE_INIT_DATA);
    expect(text).toContain(REDACTED_VALUE);
  });

  it('redacts the initData header the mini app carries (issue #34)', () => {
    // The header name is lowercase, matching how Node exposes request
    // headers; the redaction path is built from the same constant the
    // resolver reads, so the two cannot drift apart.
    const { logger, stream } = createCapturingLogger();
    logger.info({ req: { headers: { [INIT_DATA_HEADER_NAME]: FAKE_INIT_DATA } } }, 'request with init data header');

    const text = stream.allText();
    expect(text).not.toContain(FAKE_INIT_DATA);
    expect(text).toContain(REDACTED_VALUE);
  });

  it('redacts the authorization header carried by Fastify request logs', () => {
    const { logger, stream } = createCapturingLogger();
    logger.info({ req: { headers: { authorization: 'Bearer super-secret' } } }, 'request log');

    expect(stream.allText()).not.toContain('super-secret');
  });

  it('keeps ordinary fields intact so logs stay useful', () => {
    const { logger, stream } = createCapturingLogger();
    logger.info({ chatId: '-1001234567890', messageId: 42, status: 'member' }, 'photo sent');

    const [line] = stream.parsedLines();
    expect(line!['chatId']).toBe('-1001234567890');
    expect(line!['messageId']).toBe(42);
    expect(line!['status']).toBe('member');
  });
});