/**
 * Helpers for the unified error response body: every rejected answer
 * carries `{ error: { code, message, details? } }` (the error handler
 * builds it centrally). Tests read the stable machine code through
 * errorCodeOf instead of repeating the response cast in every file.
 */

/** The error body of a rejected answer (the API's unified error shape). */
export interface ErrorBody {
  /** The error payload: stable machine code, human message, optional details. */
  error: { code: string; message?: string };
}

/**
 * Reads the stable machine code from an error response body.
 *
 * @param response The inject response carrying an error body.
 * @returns The machine code from body.error.code.
 */
export function errorCodeOf(response: { json(): unknown }): string {
  return (response.json() as ErrorBody).error.code;
}