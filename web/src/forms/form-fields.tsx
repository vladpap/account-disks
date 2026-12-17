import type { RefObject } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { REFERENCE_DATA_FAILURE_TITLE } from './form-data.js';

/**
 * The shared JSX parts of the form sheets (spec #19).
 *
 * The intake and own-media sheets repeat the same two pieces around
 * their photo field: the hidden native camera capture input (the
 * codebase's documented raw <input> exception) and the reference-data
 * failure banner with its retry. This module owns both once.
 */

/** Props of the camera capture input. */
export interface PhotoCaptureInputProps {
  /** The hidden native input the «Сделать снимок» button fires. */
  inputRef: RefObject<HTMLInputElement | null>;
  /** Receives the chosen file, or null when the selection was cleared. */
  onPhotoSelected: (selectedFile: File | null) => void;
}

/**
 * The hidden native camera capture input.
 *
 * This is the codebase's one documented raw <input> exception: Astryx
 * FileInput does not expose the capture attribute, and the mobile
 * camera needs it — without capture="environment" the phone opens a
 * picker instead of the camera (issue #45, story 19). The input stays
 * functional and invisible.
 *
 * @param props The input ref and the selection callback.
 * @returns The hidden file input.
 */
export function PhotoCaptureInput({ inputRef, onPhotoSelected }: PhotoCaptureInputProps) {
  return (
    <input
      ref={inputRef}
      type="file"
      accept="image/jpeg,image/png"
      capture="environment"
      hidden
      onChange={(event) => {
        const selectedFile = event.target.files?.[0] ?? null;
        onPhotoSelected(selectedFile);
        // Reset so picking the same file again still fires onChange.
        event.target.value = '';
      }}
    />
  );
}

/** Props of the reference-data failure banner. */
export interface ReferenceDataErrorBannerProps {
  /** The Russian failure copy of the reference-data load. */
  message: string;
  /** Re-runs the reference-data load. */
  onRetry: () => void;
}

/**
 * The error banner shown while the reference lists failed to load: the
 * form stays unusable but the retry re-runs the load.
 *
 * @param props The failure copy and the retry action.
 * @returns The error Banner with the retry button.
 */
export function ReferenceDataErrorBanner({
  message,
  onRetry,
}: ReferenceDataErrorBannerProps) {
  return (
    <Banner
      status="error"
      title={REFERENCE_DATA_FAILURE_TITLE}
      description={message}
      endContent={
        <Button
          label="Повторить"
          variant="secondary"
          size="sm"
          onClick={onRetry}
        />
      }
    />
  );
}