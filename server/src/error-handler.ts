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
      const body: ErrorResponseBody = {
        error: { code: 'validation_failed', message: 'Request validation failed', details },
      };
      return reply.status(400).send(body);
    }

    if (error instanceof HttpError) {
      const body: ErrorResponseBody = {
        error: { code: error.code, message: error.message },
      };
      return reply.status(error.statusCode).send(body);
    }

    const statusCode = (error as FastifyError).statusCode;
    if (typeof statusCode === 'number') {
      const code = (error as FastifyError).code ?? 'http_error';
      const body: ErrorResponseBody = { error: { code, message: error.message } };
      return reply.status(statusCode).send(body);
    }

    request.log.error({ err: error }, 'Unhandled error');
    const body: ErrorResponseBody = {
      error: { code: 'internal_error', message: 'Internal server error' },
    };
    return reply.status(500).send(body);
  });

  app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    const body: ErrorResponseBody = {
      error: { code: 'not_found', message: `Route ${request.method} ${request.url} not found` },
    };
    reply.status(404).send(body);
  });
}