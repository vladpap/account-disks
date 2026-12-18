/**
 * An error with an HTTP meaning that the unified error handler passes
 * through to the client: status code, machine-readable code, message.
 *
 * Domain operations throw this to reject a request (e.g. 403 when an
 * administrator role is required); anything unexpected should be thrown
 * as a plain Error so the handler hides it behind a 500.
 *
 * Status-code convention for reference-not-found codes (media_type_not_found,
 * project_not_found): the same code carries two statuses depending on where
 * the id comes from — 400 when the id is a broken reference inside the
 * REQUEST BODY (the request itself is malformed, e.g.
 * requireExistingMediaTypeId in domain/receipts.ts and resolveProjectId in
 * domain/projects.ts), and 404 when the resource named in the PATH does not
 * exist (e.g. renameMediaType in domain/media-types.ts and renameProject in
 * domain/projects.ts). Both sides are pinned by tests; changing one status
 * without the other is a behavior change, not a cleanup.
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