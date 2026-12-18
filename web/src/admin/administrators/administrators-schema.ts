import { z } from 'zod';

/**
 * Client-side grant-form schema (ticket #55, spec #20).
 *
 * The server's grantAdministratorBodySchema
 * (server/src/routes/administrators.ts) is the source of truth —
 * validation stays on the server. This module mirrors the same field
 * names and rules so the grant form catches mistakes before the request
 * goes out; it is a UX duplication only and must never drift into a
 * second validation authority.
 *
 * The form delivers both fields as strings (text inputs), so the
 * Telegram user id is coerced exactly like the server coerces it: a
 * whole positive number. The name is trimmed and must stay non-empty —
 * the users row needs a non-null first name.
 *
 * There is no users-directory endpoint, so the form has exactly these
 * two fields: the administrator types the participant's Telegram user
 * id and display name by hand (spec #20 ticket #55 does not demand a
 * picker).
 */

/**
 * Validation schema for the grant form fields; mirrors
 * grantAdministratorBodySchema in server/src/routes/administrators.ts.
 */
export const grantAdministratorSchema = z.object({
  telegramUserId: z.coerce.number().int().positive(),
  firstName: z.string().trim().min(1),
});

/** The grant form fields after zod validation. */
export type ValidatedGrantAdministratorForm = z.infer<typeof grantAdministratorSchema>;