/**
 * An error with an HTTP meaning that the unified error handler passes
 * through to the client: status code, machine-readable code, message.
 *
 * Domain operations throw this to reject a request (e.g. 403 when an
 * administrator role is required); anything unexpected should be thrown
 * as a plain Error so the handler hides it behind a 500.
 */
export class HttpError extends Error {
  /** HTTP status code sent to the client. */
  readonly statusCode: number;
  /** Machine-readable error code, stable for clients to match on. */
  readonly code: string;

  /**
   * @param statusCode HTTP status code.
   * @param code Machine-readable error code.
   * @param message Human-readable explanation.
   */
  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
  }
}