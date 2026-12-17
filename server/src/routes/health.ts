import type { FastifyInstance } from 'fastify';

/**
 * Registers the health endpoint.
 *
 * The endpoint is public (no member required) so infrastructure can probe
 * the service without Telegram identity. Returns 200 with a fixed body
 * while the process is up and serving requests.
 *
 * @param app The Fastify instance to register the route on.
 */
export function registerHealthRoute(app: FastifyInstance): void {
  app.get('/health', async () => ({ status: 'ok' }));
}