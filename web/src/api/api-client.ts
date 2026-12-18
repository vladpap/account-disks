/**
 * The mini app's API client (issue #40): the single seam every request
 * to the server goes through.
 *
 * The server verifies the Telegram session per request through the
 * x-telegram-init-data header (constant INIT_DATA_HEADER_NAME in
 * server/src/telegram/init-data.ts — the same name is mirrored here, and
 * the server redacts it from request logs). The client attaches the
 * header to EVERY request; the initData itself is a session credential:
 * it is never logged, echoed, or put into a URL.
 *
 * Failures surface as ApiError with the HTTP status and the machine-
 * readable code from the server's error envelope ({ error: { code,
 * message } }, server/src/error-handler.ts). The envelope's English
 * message is for developers only — the UI maps codes to Russian text
 * (see the auth screens and story 25).
 */

/**
 * Header carrying the Telegram initData on every API request; mirrors
 * INIT_DATA_HEADER_NAME in server/src/telegram/init-data.ts.
 */
export const INIT_DATA_HEADER_NAME = 'x-telegram-init-data';

/**
 * One per-field failure detail from the error envelope; the server sends
 * them only on 400 validation_failed ({ path, message }, dot-separated
 * paths — server/src/error-handler.ts). The message is English and for
 * developers; the UI maps the path to Russian text (issue #45).
 */
export interface ApiErrorDetail {
  /** Dot-separated field path, e.g. 'quantity'; '' for a form-level rule. */
  path: string;
  /** The server's English detail message (developer-facing only). */
  message: string;
}

/** An API failure with the HTTP status and the envelope's error code. */
export class ApiError extends Error {
  /** HTTP status of the failed response. */
  readonly status: number;
  /** Machine-readable code from the error envelope ('http_error' fallback). */
  readonly code: string;
  /** Per-field failure details, when the envelope carried them. */
  readonly details: ReadonlyArray<ApiErrorDetail> | undefined;

  /**
   * @param status HTTP status of the failed response.
   * @param code Error code; the envelope's code, or 'http_error' when the
   *   body was not the structured envelope.
   * @param message The envelope's English message (developer-facing only).
   * @param details The envelope's field details, when present.
   */
  constructor(
    status: number,
    code: string,
    message: string,
    details?: ReadonlyArray<ApiErrorDetail>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** The request interface the app screens use; the client implements it. */
export interface ApiClient {
  /**
   * Performs one API request with the session header attached.
   *
   * @param path Request path, e.g. '/api/me' (same-origin).
   * @param init Standard fetch options (method, body, ...); headers are
   *   merged with the session header, never replaced by it.
   * @returns The parsed JSON body.
   * @throws ApiError When the response status is not ok.
   */
  request<T>(path: string, init?: RequestInit): Promise<T>;

  /**
   * Performs one API request and returns the raw response body as a
   * Blob (issue #70 photo bytes).
   *
   * An <img src> cannot carry the x-telegram-init-data header, so the
   * screens that show a photo fetch its bytes through this seam and
   * render them from an object URL instead of pointing <img> at the URL.
   *
   * @param path Request path, e.g. '/api/photos/<year-month>/<file>'.
   * @param init Standard fetch options (method, body, ...); headers are
   *   merged with the session header, never replaced by it.
   * @returns The response body as a Blob.
   * @throws ApiError When the response status is not ok.
   */
  requestBlob(path: string, init?: RequestInit): Promise<Blob>;
}

/**
 * Builds the API client for one session.
 *
 * @param initData The Telegram WebApp initData (window.Telegram.WebApp.initData).
 * @param fetchImpl Fetch implementation; injected so tests run on a
 *   recording fake (decision #15: no test reaches real Telegram).
 * @returns The client that attaches the session header to every request.
 */
export function createApiClient(
  initData: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): ApiClient {
  /**
   * Sends one request with the session header attached and turns a
   * failed response into an ApiError; the body reader is left to the
   * caller (JSON for request, Blob for requestBlob).
   */
  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set(INIT_DATA_HEADER_NAME, initData);
    const response = await fetchImpl(path, { ...init, headers });
    if (!response.ok) {
      throw await toApiError(response);
    }
    return response;
  }

  return {
    async request<T>(path: string, init: RequestInit = {}): Promise<T> {
      const response = await send(path, init);
      return (await response.json()) as T;
    },

    async requestBlob(path: string, init: RequestInit = {}): Promise<Blob> {
      const response = await send(path, init);
      return response.blob();
    },
  };
}

/**
 * Turns a failed response into an ApiError from the server's error
 * envelope; a body that is not the envelope (a proxy HTML page, an empty
 * body) falls back to the 'http_error' code with the HTTP status kept.
 *
 * @param response The failed fetch response.
 * @returns The ApiError to throw.
 */
async function toApiError(response: Response): Promise<ApiError> {
  let code = 'http_error';
  let message = '';
  let details: ApiErrorDetail[] | undefined;
  try {
    const body: unknown = await response.json();
    const envelope = (body as { error?: { code?: unknown; message?: unknown; details?: unknown } } | null)?.error;
    if (typeof envelope?.code === 'string') {
      code = envelope.code;
    }
    if (typeof envelope?.message === 'string') {
      message = envelope.message;
    }
    details = parseErrorDetails(envelope?.details);
  } catch {
    // The body was not JSON; the fallback code stands.
  }
  return new ApiError(response.status, code, message, details);
}

/**
 * Keeps only the well-formed entries of the envelope's details array;
 * anything else (a non-array, malformed entries) is dropped so the
 * message mapping never sees junk.
 *
 * @param value The envelope's details value.
 * @returns The well-formed details, or undefined when there are none.
 */
function parseErrorDetails(value: unknown): ApiErrorDetail[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const details: ApiErrorDetail[] = [];
  for (const entry of value) {
    const detail = entry as { path?: unknown; message?: unknown } | null;
    if (typeof detail?.path === 'string' && typeof detail?.message === 'string') {
      details.push({ path: detail.path, message: detail.message });
    }
  }
  return details.length > 0 ? details : undefined;
}