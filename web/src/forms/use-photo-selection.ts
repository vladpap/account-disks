import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { ApiError } from '../api/api-client.js';
// The photo-upload rules are the shared upload rules of
// server/src/domain/photos.ts, hosted in the intake schema module
// (documented there and re-exported by the own-media schema); the hook
// imports them from the host, the same place the own-media schema does.
import {
  MAX_PHOTO_BYTES,
  detectImageFormat,
  readPhotoHeader,
} from '../intake/intake-schema.js';
import { serverRuleMessage, type FieldStatus } from './form-data.js';

/**
 * The photo-selection state shared by the intake and own-media sheets
 * (spec #19).
 *
 * Both sheets pick a photo the same way: a chosen file is accepted only
 * when it passes the client-side mirror of the server photo rules
 * (≤ MAX_PHOTO_BYTES and a jpeg/png file signature) — the server stays
 * the source of truth; this pre-check exists so the user sees the
 * Russian reason immediately instead of after a round trip. The chosen
 * photo is previewed through an object URL whose lifetime the hook
 * manages (the previous URL is revoked when the photo changes). The
 * camera capture input itself (the documented raw <input> exception)
 * lives in forms/form-fields.tsx.
 *
 * The sheets differ only in whether the photo is REQUIRED (intake,
 * story 19) or OPTIONAL (own-media, story 24, решение #7); that
 * difference lives in each form's submit handler, not here.
 */

/** The options of the photo-selection hook. */
export interface PhotoSelectionOptions {
  /**
   * The form's failure mapping (story 25); the photo rule checks build
   * their Russian messages through it.
   */
  mapFailureToMessage: (failure: unknown) => string;
  /**
   * Reports the photo field's inline status: an error status marks the
   * field, undefined clears a previous mark.
   */
  reportPhotoStatus: (status: FieldStatus | undefined) => void;
}

/** The photo state and handlers a form sheet renders from. */
export interface PhotoSelection {
  /** The chosen photo, null when none is chosen. */
  photo: File | null;
  /** Replaces or clears the photo (the Thumbnail remove action). */
  setPhoto: Dispatch<SetStateAction<File | null>>;
  /** The object URL previewing the photo, null while none is chosen. */
  previewUrl: string | null;
  /** The hidden native camera input the «Сделать снимок» button fires. */
  cameraInputRef: RefObject<HTMLInputElement | null>;
  /**
   * Accepts a chosen photo when it passes the client-side photo rules,
   * or rejects it with the Russian rule message.
   *
   * @param selectedFile The chosen file, or null when selection was cleared.
   */
  handlePhotoSelected: (selectedFile: File | null) => Promise<void>;
}

/**
 * Owns the chosen photo, its preview URL, and the camera-input ref.
 *
 * @param options The form's failure mapping and photo-status reporter.
 * @returns The photo state and the selection handler.
 */
export function usePhotoSelection(options: PhotoSelectionOptions): PhotoSelection {
  const { mapFailureToMessage, reportPhotoStatus } = options;
  const [photo, setPhoto] = useState<File | null>(null);

  // The camera capture input: Astryx FileInput does not expose the
  // capture attribute, and the mobile camera needs it.
  const cameraInputRef = useRef<HTMLInputElement>(null);

  // The preview URL lives as long as the chosen photo; the effect's
  // cleanup revokes the previous one when the photo changes.
  const previewUrl = useMemo(() => (photo === null ? null : URL.createObjectURL(photo)), [photo]);
  useEffect(() => {
    return () => {
      if (previewUrl !== null) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const handlePhotoSelected = useCallback(
    async (selectedFile: File | null): Promise<void> => {
      reportPhotoStatus(undefined);
      if (selectedFile === null) {
        setPhoto(null);
        return;
      }
      if (selectedFile.size > MAX_PHOTO_BYTES) {
        setPhoto(null);
        reportPhotoStatus({
          type: 'error',
          message: serverRuleMessage(mapFailureToMessage, 413, 'photo_too_large'),
        });
        return;
      }
      const headerBytes = await readPhotoHeader(selectedFile);
      if (detectImageFormat(headerBytes) === null) {
        setPhoto(null);
        reportPhotoStatus({
          type: 'error',
          message: serverRuleMessage(mapFailureToMessage, 400, 'photo_unsupported_type'),
        });
        return;
      }
      setPhoto(selectedFile);
    },
    [mapFailureToMessage, reportPhotoStatus],
  );

  return { photo, setPhoto, previewUrl, cameraInputRef, handlePhotoSelected };
}