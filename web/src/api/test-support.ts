/**
 * Test support for the data-loader tests (spec #20): the routing fake
 * fetch shared by every test that drives a real ApiClient against
 * canned responses, so no test reaches the network or Telegram
 * (decision #15).
 *
 * The fake routes each request URL through a caller-supplied answer
 * function and records the requested URLs in order — what the loader
 * tests pin: which endpoints a loader hits, and that the payloads and
 * failures combine as the screen expects.
 */

/**
 * Builds a routing fake fetch and the recorder of requested URLs.
 *
 * @param responseForUrl Returns the canned Response for a request URL;
 *   called once per request, so it may return a fresh Response each
 *   time (a Response body is single-use). Throw to model a request
 *   that should never go out.
 * @returns The fetch implementation for createApiClient, plus the
 *   requested-URLs list (push order, URLs as the client sent them).
 */
export function createRoutingFetch(
  responseForUrl: (url: string) => Response,
): { fetchImpl: typeof fetch; requestedUrls: string[] } {
  const requestedUrls: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    requestedUrls.push(String(url));
    // A fresh Response per call: a Response body is single-use.
    return responseForUrl(String(url));
  }) as unknown as typeof fetch;
  return { fetchImpl, requestedUrls };
}