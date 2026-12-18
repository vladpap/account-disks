/**
 * Request-timeout behaviour of the production Telegram client (issue #69).
 *
 * A network black hole (DNS resolves, TCP connections never establish)
 * used to make every Bot API call hang forever: fetch has no default
 * timeout. createBoundedFetch aborts each request after the configured
 * bound, and the AbortError maps onto TelegramClientError, so the
 * membership check fails closed (issue #18, story 13) and the outbox
 * sender keeps its retry/pending semantics.
 *
 * The injected fetch below never answers on its own and rejects only when
 * its abort signal fires — exactly how a real hung fetch behaves — so the
 * test exercises the real timeout path. The injected bound is 20 ms of
 * real time; nothing else in the test depends on wall-clock values.
 */
import { describe, expect, it } from 'vitest';
import { TelegramClientError } from '../src/telegram/client.js';
import { createGrammyTelegramClient } from '../src/telegram/grammy-client.js';

/** A fake token in the shape BotFather issues; never a real secret. */
const TEST_BOT_TOKEN = '7777777777:ATestTimeoutTokenDoNotUseInProd0000';

/** The test group chat id; the client never contacts real Telegram. */
const TEST_GROUP_CHAT_ID = '-1001234567890';

/**
 * A fetch that never resolves by itself and rejects when its abort signal
 * fires, mirroring how a real hung fetch behaves under AbortSignal.timeout.
 *
 * The rejection is a TimeoutError DOMException: AbortSignal.timeout — the
 * mechanism the bounded fetch uses (issue #69) — aborts with that exact
 * shape, so the fake matches what a real undici fetch rejects with when the
 * request bound ends a hung request. Rejecting with a plain AbortError here
 * would be mock drift: the real dependency never raises it on the timeout
 * path, and the test would guard a shape production never produces.
 *
 * @returns A fetch implementation that only settles through the abort.
 */
function createHangingFetch(): typeof fetch {
  return (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      });
    });
}

describe('grammy client request timeout (issue #69)', () => {
  it('rejects the membership check with TelegramClientError when the request hangs', async () => {
    const client = createGrammyTelegramClient({
      botToken: TEST_BOT_TOKEN,
      groupChatId: TEST_GROUP_CHAT_ID,
      apiClientOptions: { fetch: createHangingFetch() },
      requestTimeoutMs: 20,
    });

    const result = await client.isUserInGroupChat(47110001).then(
      () => null,
      (error: unknown) => error,
    );

    expect(result).toBeInstanceOf(TelegramClientError);
    expect((result as Error).message).toMatch(/timed out/i);
    // The message must not carry the request URL — the only place the bot
    // token lives (issue #18, decision #16).
    expect((result as Error).message).not.toContain(TEST_BOT_TOKEN);
  });

  it('rejects a send with the same bounded error so the sender keeps its retry semantics', async () => {
    const client = createGrammyTelegramClient({
      botToken: TEST_BOT_TOKEN,
      groupChatId: TEST_GROUP_CHAT_ID,
      apiClientOptions: { fetch: createHangingFetch() },
      requestTimeoutMs: 20,
    });

    const result = await client.sendTextMessage('test caption').then(
      () => null,
      (error: unknown) => error,
    );

    expect(result).toBeInstanceOf(TelegramClientError);
    expect((result as Error).message).toMatch(/timed out/i);
  });
});