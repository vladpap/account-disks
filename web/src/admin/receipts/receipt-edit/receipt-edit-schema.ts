import { z } from 'zod';

/**
 * Client-side correction-body schema for the admin card correction
 * (issue #51, spec #20 stories 4–6).
 *
 * The server's receiptEditBodySchema (server/src/routes/receipts.ts,
 * issue #28) is the source of truth — validation stays on the server.
 * This module mirrors the same field names and rules so the correction
 * form can catch a malformed body before the JSON PATCH goes out; it is
 * a UX duplication only and must never drift into a second validation
 * authority (the #45/#46/#54 pattern).
 *
 * The mirrored contract (server/test/receipts-edit.test.ts):
 * - strict body: `kind` and every other non-editable key are rejected;
 * - at least one field required — an empty correction is not a request;
 * - ids and the quantity are coerced integers ≥ 1;
 * - business dates are ISO 'YYYY-MM-DD' strings and are correctable but
 *   NOT clearable: a provided date always stores a value, and null can
 *   never reach the server (documented server limitation) — the form
 *   reflects this by never putting an empty date into the body (see
 *   receipt-edit-body.ts);
 * - text fields are clearable: an empty (or whitespace-only) string
 *   stores as null on the server.
 */

/**
 * Validation schema for the correction JSON body; mirrors
 * receiptEditBodySchema in server/src/routes/receipts.ts.
 */
export const receiptEditBodySchema = z
  .object({
    mediaTypeId: z.coerce.number().int().min(1).optional(),
    quantity: z.coerce.number().int().min(1).optional(),
    projectId: z.coerce.number().int().min(1).optional(),
    naming: z.string().optional(),
    intakeDate: z.iso.date().optional(),
    intakeNote: z.string().optional(),
    handoverDate: z.iso.date().optional(),
    handoverNote: z.string().optional(),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Provide at least one card field to correct',
  });

/** The correction body after zod validation. */
export type ValidatedReceiptEditBody = z.infer<typeof receiptEditBodySchema>;