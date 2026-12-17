import { z } from 'zod';

/**
 * Client-side handover body schema (issue #44, spec #19 stories 21–23).
 *
 * The server's handoverBodySchema (server/src/routes/receipts.ts) is the
 * source of truth — validation stays on the server (spec #19,
 * Implementation Decisions). This module mirrors the same field names and
 * rules so the handover sheet can catch a malformed body before the JSON
 * request goes out; it is a UX duplication only and must never drift
 * into a second validation authority (the #45/#46 pattern).
 *
 * The body is deliberately tiny — one optional string, the заметка
 * отдачи:
 * - handoverDate and the author are set by the server (todayInMoscow()
 *   and the authenticated member) and are NEVER sent (story 23: the
 *   registry dates stay trustworthy);
 * - a partial handover is described in the note only and changes nothing
 *   else — the quantity never changes (решение #7);
 * - unknown fields are ignored like on the server route, so the test
 *   suite pins that a stray handoverDate from a stale client can never
 *   reach the stamp.
 */

/**
 * Validation schema for the handover JSON body; mirrors
 * handoverBodySchema in server/src/routes/receipts.ts.
 */
export const handoverBodySchema = z.object({
  handoverNote: z.string().optional(),
});

/** The handover body after zod validation. */
export type ValidatedHandoverBody = z.infer<typeof handoverBodySchema>;