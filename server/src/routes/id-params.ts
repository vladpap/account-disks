import { z } from 'zod';

/**
 * Shared path-param validation schemas for the routes that address a row
 * by numeric id. Every such route parses its params through one of these
 * schemas, so the id contract — a positive integer — is stated once here
 * instead of copied into each route file.
 */

/** Path-params schema for routes addressing a receipt card by id. */
export const receiptIdParamsSchema = z.object({
  id: z.coerce.number().int().min(1),
});

/** Path-params schema for routes addressing a media type by id. */
export const mediaTypeIdParamsSchema = z.object({
  id: z.coerce.number().int().min(1),
});

/** Path-params schema for routes addressing a project by id. */
export const projectIdParamsSchema = z.object({
  id: z.coerce.number().int().min(1),
});