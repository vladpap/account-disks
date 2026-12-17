import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { HttpError } from './errors.js';

/** One failed field inside a validation error. */
interface ValidationErrorDetail {
  /** Dot-separated field path, e.g. "quantity". */
  path: string;
  message: string;
}

/** Structured error body shared by every failure response. */
interface ErrorResponseBody {
  error: {
    code: string;
    message: string;
    details?: ValidationErrorDetail[];
  };
}

/**
 * Sends the structured error body with the given status.
 *
 * Every failure response in the application goes through this function, so
 * clients always see `{ error: { code, message, details? } }`.
 *
 * @param reply The reply to send the error on.
 * @param statusCode HTTP status code.
 * @param code Machine-readable error code.
 * @param message Human-readable explanation.
 * @param details Optional per-field validation details.
 */
function sendError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
  details?: ValidationErrorDetail[],
): void {
  const body: ErrorResponseBody = { error: { code, message, details } };
  reply.status(statusCode).send(body);
}

/**
 * A fallback tried before the structured JSON 404 for unknown routes.
 *
 * The SPA static-serving slice (issue #40) injects its history fallback
 * through this seam: it claims GET requests that are not /api paths and
 * answers them with the app shell. Returning false lets the structured
 * 404 through, so every request the fallback does not claim keeps the
 * existing JSON contract.
 */
export type NotFoundFallback = (request: FastifyRequest, reply: FastifyReply) => boolean;

/** Options for registerErrorHandling. */
export interface ErrorHandlingOptions {
  /**
   * Optional fallback consulted before the structured 404; see
   * NotFoundFallback. Omitted in API-only mode.
   */
  notFoundFallback?: NotFoundFallback;
}

/**
 * Sends the structured 404 body for a route the application does not know.
 *
 * Extracted from the not-found handler so the SPA static-serving module
 * (issue #40) can keep the exact same JSON contract for every request its
 * history fallback does not claim (e.g. unknown /api paths).
 *
 * @param reply The reply to send the error on.
 * @param request The request that matched no route.
 */
export function sendStructuredNotFound(reply: FastifyReply, request: FastifyRequest): void {
  sendError(reply, 404, 'not_found', `Route ${request.method} ${request.url} not found`);
}

/**
 * Registers the unified error handling of the application.
 *
 * Every failure leaves the server as `{ error: { code, message, details? } }`
 * with a meaningful HTTP status:
 * - zod validation failures become 400 with per-field details;
 * - HttpError passes its own status, code, and message through;
 * - Fastify's own errors (bad JSON, payload too large, ...) keep their
 *   status and code;
 * - anything else is logged and hidden behind a generic 500.
 *
 * Routes validate request input with zod schemas (`schema.parse(request.body)`
 * or `schema.parse(request.query)`); the resulting ZodError flows into this
 * handler and becomes a 400. The foundation slice has no input-carrying
 * route yet; domain routes adopt this pattern (see test/errors.test.ts for
 * the end-to-end contract).
 *
 * Unknown routes answer with a structured 404 instead of Fastify's default.
 * When ErrorHandlingOptions.notFoundFallback is provided (the SPA history
 * fallback, issue #40), it is consulted first and may claim the request.
 *
 * @param app The Fastify instance to register the handlers on.
 * @param options Optional not-found fallback seam.
 */
export function registerErrorHandling(
  app: FastifyInstance,
  options: ErrorHandlingOptions = {},
): void {
  app.setErrorHandler((error: FastifyError | ZodError | HttpError | Error, request: FastifyRequest, reply: FastifyReply) => {
    if (error instanceof ZodError) {
      const details = error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      }));
      sendError(reply, 400, 'validation_failed', 'Request validation failed', details);
      return;
    }

    if (error instanceof HttpError) {
      sendError(reply, error.statusCode, error.code, error.message);
      return;
    }

    const statusCode = (error as FastifyError).statusCode;
    if (typeof statusCode === 'number') {
      sendError(reply, statusCode, (error as FastifyError).code ?? 'http_error', error.message);
      return;
    }

    request.log.error({ err: error }, 'Unhandled error');
    sendError(reply, 500, 'internal_error', 'Internal server error');
  });

  app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    // Fastify forbids setting a second not-found handler, so the SPA
    // history fallback (issue #40) joins through this seam instead of
    // replacing the handler; the structured 404 stays the last resort.
    if (options.notFoundFallback !== undefined && options.notFoundFallback(request, reply)) {
      return;
    }
    sendStructuredNotFound(reply, request);
  });
}