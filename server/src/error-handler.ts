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
 *
 * @param app The Fastify instance to register the handlers on.
 */
export function registerErrorHandling(app: FastifyInstance): void {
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
    sendError(reply, 404, 'not_found', `Route ${request.method} ${request.url} not found`);
  });
}