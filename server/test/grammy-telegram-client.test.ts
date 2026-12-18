/**
 * Contract tests for the grammy Telegram client (issue #33).
 *
 * These tests drive the production client through grammY's own custom-fetch
 * seam (`ApiClientOptions.fetch`), so they exercise the real grammY request
 * path — URL building, multipart payload, error mapping — while no test
 * ever reaches real Telegram (issue #18, decision #15). The Bot instance is
 * constructed but never launched: the tests also document that building the
 * client performs no network activity on its own.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  TelegramClientError,
  TelegramRateLimitedError,
  type TelegramClient,
} from '../src/telegram/client.js';
import { createGrammyTelegramClient } from '../src/telegram/grammy-client.js';
import { MINIMAL_JPEG_BYTES } from './support/fixtures.js';

/** Syntactically plausible but fake bot token; must never leak into messages. */
const FAKE_BOT_TOKEN = '123456:TEST-fake-token-for-contract-tests';

/** Group chat id under test, shaped like a real supergroup id. */
const GROUP_CHAT_ID = '-1001234567890';

/** A Telegram user id checked for membership. */
const CHECKED_TELEGRAM_USER_ID = 47110001;

/** One API call the fake fetch received, with its body already read. */
interface RecordedApiCall {
  url: string;
  bodyText: string;
}

/** Builds a Bot API JSON response for the fake fetch to return. */
function telegramResponse(body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** Reads a fetch body (JSON string or multipart stream) into text. */
async function readBodyAsText(body: unknown): Promise<string> {
  if (body === undefined || body === null) {
    return '';
  }
  if (typeof body === 'string') {
    return body;
  }
  if (body instanceof Readable) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of body) {
      chunks.push(chunk as Uint8Array);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  return String(body);
}

/**
 * Builds a client whose grammY calls go through a fake fetch, and the list
 * of calls that fake fetch received.
 */
function createClientWithFakeFetch(
  respond: (call: RecordedApiCall) => Response,
): { client: TelegramClient; calls: RecordedApiCall[] } {
  const calls: RecordedApiCall[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const bodyText = await readBodyAsText(init?.body);
    const call = { url, bodyText };
    calls.push(call);
    return respond(call);
  };
  const client = createGrammyTelegramClient({
    botToken: FAKE_BOT_TOKEN,
    groupChatId: GROUP_CHAT_ID,
    apiClientOptions: { fetch: fakeFetch },
  });
  return { client, calls };
}

/** Captures a rejected promise's error so tests can assert on it. */
async function captureError(operation: Promise<unknown>): Promise<unknown> {
  return operation.catch((error: unknown) => error);
}

describe('createGrammyTelegramClient (issue #33)', () => {
  let photoDirectory: string;
  let photoPath: string;

  beforeAll(() => {
    // InputFile reads the photo from disk when the call is made, so the
    // contract test needs a real (tiny) file.
    photoDirectory = mkdtempSync(path.join(tmpdir(), 'grammy-client-test-'));
    photoPath = path.join(photoDirectory, 'photo.jpg');
    writeFileSync(photoPath, MINIMAL_JPEG_BYTES);
  });

  afterAll(() => {
    rmSync(photoDirectory, { recursive: true, force: true });
  });

  it('builds a sender-only client exposing exactly the three Telegram operations', () => {
    // Constructing the client must not throw and must not need the network;
    // polling is never started (decision #5).
    const client = createGrammyTelegramClient({
      botToken: FAKE_BOT_TOKEN,
      groupChatId: GROUP_CHAT_ID,
    });
    expect(typeof client.isUserInGroupChat).toBe('function');
    expect(typeof client.sendPhotoMessage).toBe('function');
    // The caption-only operation the outbox sender needs for photo-less
    // events (issue #36): own media may arrive without a photo.
    expect(typeof client.sendTextMessage).toBe('function');
  });

  it('sends a photo message with caption to the configured group chat', async () => {
    const caption = 'Поступило · проект «Fixture Project»';
    const { client, calls } = createClientWithFakeFetch(() =>
      telegramResponse({ ok: true, result: { message_id: 4711 } }),
    );

    const sent = await client.sendPhotoMessage({ photoPath, caption });

    expect(sent).toEqual({ messageId: 4711 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://api.telegram.org/bot${FAKE_BOT_TOKEN}/sendPhoto`);
    // The multipart body carries the configured chat, the caption, and the
    // photo read from its local path.
    expect(calls[0]!.bodyText).toContain('name="chat_id"');
    expect(calls[0]!.bodyText).toContain(GROUP_CHAT_ID);
    expect(calls[0]!.bodyText).toContain('name="caption"');
    expect(calls[0]!.bodyText).toContain(caption);
    expect(calls[0]!.bodyText).toContain('name="photo"');
    expect(calls[0]!.bodyText).toContain('photo.jpg');
  });

  it('sends a caption-only text message to the configured group chat', async () => {
    // Own-media events may carry no photo (issue #25), yet decision #5
    // still requires exactly one message per event; the sender delivers
    // those with this caption-only operation (issue #36).
    const caption = 'Отданы свои носители · DVD проект «Fixture Project»';
    const { client, calls } = createClientWithFakeFetch(() =>
      telegramResponse({ ok: true, result: { message_id: 4712 } }),
    );

    const sent = await client.sendTextMessage(caption);

    expect(sent).toEqual({ messageId: 4712 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://api.telegram.org/bot${FAKE_BOT_TOKEN}/sendMessage`);
    // Without a file the Bot API call travels as JSON, not multipart.
    const sentBody = JSON.parse(calls[0]!.bodyText) as Record<string, unknown>;
    expect(sentBody).toEqual({ chat_id: GROUP_CHAT_ID, text: caption });
  });

  it.each([
    ['creator', true],
    ['administrator', true],
    ['member', true],
    ['restricted', true],
    ['left', false],
    ['kicked', false],
  ] as const)('treats getChatMember status "%s" as member=%s', async (status, expectedMember) => {
    const { client, calls } = createClientWithFakeFetch(() =>
      telegramResponse({ ok: true, result: { status, user: { id: CHECKED_TELEGRAM_USER_ID } } }),
    );

    const isMember = await client.isUserInGroupChat(CHECKED_TELEGRAM_USER_ID);

    expect(isMember).toBe(expectedMember);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain('/getChatMember');
    expect(calls[0]!.bodyText).toContain(String(CHECKED_TELEGRAM_USER_ID));
    expect(calls[0]!.bodyText).toContain(GROUP_CHAT_ID);
  });

  it('surfaces a 429 as TelegramRateLimitedError carrying retry_after', async () => {
    const rateLimitedBody = {
      ok: false,
      error_code: 429,
      description: 'Too Many Requests: retry after 7',
      parameters: { retry_after: 7 },
    };

    const sendClient = createClientWithFakeFetch(() => telegramResponse(rateLimitedBody));
    const sendError = await captureError(sendClient.client.sendPhotoMessage({ photoPath, caption: 'x' }));
    expect(sendError).toBeInstanceOf(TelegramRateLimitedError);
    expect((sendError as TelegramRateLimitedError).retryAfterSeconds).toBe(7);

    const textClient = createClientWithFakeFetch(() => telegramResponse(rateLimitedBody));
    const textError = await captureError(textClient.client.sendTextMessage('x'));
    expect(textError).toBeInstanceOf(TelegramRateLimitedError);
    expect((textError as TelegramRateLimitedError).retryAfterSeconds).toBe(7);

    const membershipClient = createClientWithFakeFetch(() => telegramResponse(rateLimitedBody));
    const membershipError = await captureError(
      membershipClient.client.isUserInGroupChat(CHECKED_TELEGRAM_USER_ID),
    );
    expect(membershipError).toBeInstanceOf(TelegramRateLimitedError);
    expect((membershipError as TelegramRateLimitedError).retryAfterSeconds).toBe(7);
  });

  it('falls back to the default retry delay when a 429 carries no retry_after', async () => {
    const { client } = createClientWithFakeFetch(() =>
      telegramResponse({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: {} }),
    );

    const error = await captureError(client.isUserInGroupChat(CHECKED_TELEGRAM_USER_ID));

    expect(error).toBeInstanceOf(TelegramRateLimitedError);
    // The documented fallback when Telegram omits retry_after.
    expect((error as TelegramRateLimitedError).retryAfterSeconds).toBe(5);
  });

  it('wraps other Bot API errors in TelegramClientError without leaking the token', async () => {
    const { client } = createClientWithFakeFetch(() =>
      telegramResponse({
        ok: false,
        error_code: 400,
        description: 'Bad Request: user not found',
        parameters: {},
      }),
    );

    const error = await captureError(client.isUserInGroupChat(CHECKED_TELEGRAM_USER_ID));

    expect(error).toBeInstanceOf(TelegramClientError);
    expect(error).not.toBeInstanceOf(TelegramRateLimitedError);
    const message = (error as Error).message;
    expect(message).toContain('Bad Request: user not found');
    // The request URL contains the bot token; error messages must not (decision #16).
    expect(message).not.toContain(FAKE_BOT_TOKEN);
  });

  it('wraps network failures in TelegramClientError without leaking the token', async () => {
    const unreachableFetch: typeof fetch = async () => {
      throw new Error('connect ECONNREFUSED');
    };
    const client = createGrammyTelegramClient({
      botToken: FAKE_BOT_TOKEN,
      groupChatId: GROUP_CHAT_ID,
      apiClientOptions: { fetch: unreachableFetch },
    });

    const error = await captureError(client.sendPhotoMessage({ photoPath, caption: 'x' }));

    expect(error).toBeInstanceOf(TelegramClientError);
    expect(error).not.toBeInstanceOf(TelegramRateLimitedError);
    expect((error as Error).message).not.toContain(FAKE_BOT_TOKEN);
  });
});