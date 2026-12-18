import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { NotFoundFallback } from '../error-handler.js';

/**
 * Static serving of the built mini app SPA (issue #40, ADR 0001).
 *
 * One process serves the API and the SPA (ADR 0001), so the built web
 * package is served from this module's directory next to the JSON routes.
 * The API lives entirely under the `/api` prefix, which keeps the two
 * route families separable here: the static handler claims files that
 * exist in the build directory, and the history fallback claims every
 * other GET that is NOT an /api path. Unknown /api paths therefore keep
 * the structured JSON 404 contract instead of receiving HTML.
 *
 * Fastify forbids setting a second not-found handler, so the fallback is
 * a factory: buildApp wires it into registerErrorHandling's notFoundFallback
 * seam (see src/error-handler.ts), and the static plugin below serves the
 * files themselves.
 */

/** Options for the SPA static-serving pieces. */
export interface SpaStaticServingOptions {
  /**
   * Root directory of the built SPA: must contain index.html plus the
   * asset files the build produced (the `dist/` output of web/).
   */
  spaDirectory: string;
}

/**
 * Checks whether a directory holds a complete SPA build.
 *
 * The production entry point uses this to decide between serving the SPA
 * and serving the API only (with a startup warning), so a missing or
 * misconfigured build directory never crashes the server.
 *
 * @param directory Directory to check (the SPA_DIR value or its default).
 * @returns True when the directory contains an index.html file.
 */
export function isSpaBuildPresent(directory: string): boolean {
  return existsSync(path.join(directory, 'index.html'));
}

/**
 * Decides whether a not-found request is a candidate for the SPA history
 * fallback.
 *
 * The fallback exists so deep links into the SPA (e.g. a project screen
 * URL typed or refreshed directly) load the app shell and let the client
 * router render them. It must never claim API paths: `/api/...` keeps the
 * structured JSON 404 even for unknown paths, and non-GET methods keep it
 * too (only page navigations need the shell).
 *
 * @param request The request that matched no route.
 * @returns True when the fallback may serve index.html for this request.
 */
function isSpaHistoryCandidate(request: FastifyRequest): boolean {
  if (request.method !== 'GET') {
    return false;
  }
  // request.url carries the query string; the pathname alone decides the
  // /api boundary. The base URL is a placeholder: the request URL is
  // always a well-formed path-and-query pair here.
  const pathname = new URL(request.url, 'http://localhost').pathname;
  return pathname !== '/api' && !pathname.startsWith('/api/');
}

/**
 * Builds the SPA history fallback for the error handler's not-found seam.
 *
 * index.html is read from disk once and cached: it is the same file for
 * the whole process lifetime in production, and re-reading it per deep
 * link would add a disk read to every SPA navigation that misses a file.
 *
 * @param options The SPA directory to serve (must contain index.html).
 * @returns A NotFoundFallback that answers SPA history candidates with
 *   index.html and returns false for everything else, leaving the
 *   structured JSON 404 to the error handler.
 * @throws Error When the directory does not contain index.html — a
 *   misconfigured SPA directory must fail at startup, not at the first
 *   request (consistent with the PORT and Telegram config checks).
 */
export function createSpaHistoryFallback(options: SpaStaticServingOptions): NotFoundFallback {
  const indexHtmlPath = path.join(options.spaDirectory, 'index.html');
  if (!existsSync(indexHtmlPath)) {
    throw new Error(`SPA directory ${options.spaDirectory} does not contain index.html`);
  }
  let cachedIndexHtml: string | null = null;
  const readIndexHtml = (): string => {
    if (cachedIndexHtml === null) {
      cachedIndexHtml = readFileSync(indexHtmlPath, 'utf8');
    }
    return cachedIndexHtml;
  };
  return (request: FastifyRequest, reply: FastifyReply): boolean => {
    if (!isSpaHistoryCandidate(request)) {
      return false;
    }
    // no-cache: the shell must update on every deploy, while hashed asset
    // files keep the cache headers @fastify/static sets for them.
    reply.header('cache-control', 'no-cache').type('text/html').send(readIndexHtml());
    return true;
  };
}

/**
 * Registers static file serving of the built SPA on the application.
 *
 * @fastify/static is registered at the '/' prefix with its default
 * wildcard route: the more specific API routes (/api/*, /health) keep
 * priority in Fastify's router, so no API route is shadowed; paths with
 * no file fall through to the not-found handler, where the history
 * fallback (createSpaHistoryFallback) decides. Pair this with that
 * fallback through registerErrorHandling — registering one without the
 * other would answer unknown non-API GETs with the plain JSON 404.
 *
 * @param app The Fastify instance to register the serving on.
 * @param options The SPA directory to serve (must contain index.html).
 */
export function registerSpaStaticServing(
  app: FastifyInstance,
  options: SpaStaticServingOptions,
): void {
  void app.register(fastifyStatic, {
    root: options.spaDirectory,
    prefix: '/',
    index: ['index.html'],
  });
}