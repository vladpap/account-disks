import type { ApiClient } from '../../../api/api-client.js';
// The photo part name is the intake form's constant (mirrors
// PHOTO_FIELD_NAME in server/src/routes/receipts.ts): the replacement
// route rejects any other file part name, so the two sheets must post
// the same name. Reused, never reinvented.
import { PHOTO_FIELD_NAME } from '../../../intake/intake-schema.js';

/**
 * The photo-replacement submission seam (ticket #56, spec #20).
 *
 * POST /api/receipts/:id/photo (server/src/routes/receipts-photo.ts)
 * takes the replacement as multipart/form-data with exactly one file
 * part named "photo" — ≤ 10 MB, jpeg or png by file signature, both
 * rules already mirrored client-side by usePhotoSelection before this
 * module runs. The response (the updated card) is deliberately not
 * consumed: the card screen refetches its whole data set after the
 * replacement (the screen's refresh), and the photo bytes are re-fetched
 * through PhotoThumbnail when the new photoPath arrives.
 */

/**
 * Builds the multipart body of a replacement: the single «photo» part.
 *
 * @param photo The chosen photo file (already rule-checked by the sheet).
 * @returns A FormData carrying exactly one part, named PHOTO_FIELD_NAME.
 */
export function buildPhotoReplacementForm(photo: File): FormData {
  const formData = new FormData();
  formData.append(PHOTO_FIELD_NAME, photo, photo.name);
  return formData;
}

/**
 * Posts one replacement photo to the card's endpoint.
 *
 * @param apiClient The session client (initData header attached).
 * @param receiptId The card the photo is replaced on.
 * @param photo The chosen photo file.
 * @returns Nothing: the card screen refetches after the replacement.
 * @throws ApiError When the server rejects the replacement (the sheet
 *   maps it to human Russian text); a network failure propagates as the
 *   fetch TypeError.
 */
export async function submitPhotoReplacement(
  apiClient: ApiClient,
  receiptId: number,
  photo: File,
): Promise<void> {
  await apiClient.request<unknown>(`/api/receipts/${receiptId}/photo`, {
    method: 'POST',
    body: buildPhotoReplacementForm(photo),
  });
}