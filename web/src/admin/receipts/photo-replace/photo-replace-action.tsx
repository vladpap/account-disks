import { Fragment, useCallback, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { FileInput } from '@astryxdesign/core/FileInput';
import { VStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Thumbnail } from '@astryxdesign/core/Thumbnail';
import { useToast } from '@astryxdesign/core/Toast';
import type { ApiClient } from '../../../api/api-client.js';
import type { ReceiptCardDetail } from '../../../api/types.js';
import { serverRuleMessage, type FieldStatus } from '../../../forms/form-data.js';
import { PhotoCaptureInput } from '../../../forms/form-fields.js';
import { FormBottomSheet } from '../../../forms/form-sheet.js';
import { usePhotoSelection } from '../../../forms/use-photo-selection.js';
import { mapPhotoReplaceFailureToMessage } from './photo-replace-errors.js';
import { submitPhotoReplacement } from './photo-replace-submit.js';

/**
 * The «Заменить фото» action of the admin card screen (ticket #56,
 * spec #20, решение #12).
 *
 * The action is a header button plus the repo's established form-sheet
 * pattern (FormBottomSheet: purpose="form", fresh draft per opening):
 * the chosen photo passes the client-side rule mirror — usePhotoSelection,
 * the same hook the intake and own-media sheets use (≤ 10 MB, jpeg/png
 * by file signature, the rules of server/src/domain/photos.ts) — and is
 * submitted as the multipart POST /api/receipts/:id/photo through
 * photo-replace-submit.ts. Rejected submissions surface through
 * mapPhotoReplaceFailureToMessage (photo-replace-errors.ts): human
 * Russian text, never the server's English, never a promise of chat.
 *
 * Visibility: the action shows for any card, a soft-deleted card
 * included — the server accepts the replacement on deleted cards
 * (server/src/routes/receipts-photo.ts, pinned by the test
 * 'accepts a replacement on a softly deleted card'): the administrator
 * card operations work on deleted cards, and a replacement does not
 * resurrect the card. A card without a photo (own media may have none)
 * also accepts the replacement; the sheet's supporting line tells the
 * administrator which of the two situations the card is in.
 *
 * After a successful replacement the sheet confirms with the «Фото
 * заменено» toast, closes, and calls onReplaced — the card screen's
 * refresh: the screen refetches its data, the new photoPath reaches
 * PhotoThumbnail (which re-fetches the photo bytes itself — an <img src>
 * cannot carry the session header), and the card's journal then shows
 * the server-written «Заменено фото» entry.
 */

/** The confirmation toast body: the replacement only, never chat (решение #18). */
const PHOTO_REPLACED_TOAST_BODY = 'Фото заменено';

/** Props of the «Заменить фото» action. */
export interface PhotoReplaceActionProps {
  /** The session API client; every request carries the initData header. */
  apiClient: ApiClient;
  /** The loaded card the photo is replaced on (deleted cards included). */
  card: ReceiptCardDetail;
  /** Refreshes the card screen after a successful replacement. */
  onReplaced: () => void;
}

/**
 * Renders the header button and its replacement sheet.
 *
 * @param props The session client, the loaded card, the refresh callback.
 * @returns The «Заменить фото» button with the controlled sheet.
 */
export function PhotoReplaceAction({ apiClient, card, onReplaced }: PhotoReplaceActionProps) {
  const [isSheetOpen, setIsSheetOpen] = useState(false);

  return (
    <Fragment>
      <Button
        label="Заменить фото"
        variant="secondary"
        size="sm"
        onClick={() => setIsSheetOpen(true)}
      />
      <PhotoReplaceSheet
        isOpen={isSheetOpen}
        onOpenChange={setIsSheetOpen}
        apiClient={apiClient}
        card={card}
        onReplaced={onReplaced}
      />
    </Fragment>
  );
}

/** Props of the replacement sheet. */
interface PhotoReplaceSheetProps {
  /** Whether the sheet is open (controlled by the action button). */
  isOpen: boolean;
  /** Reports open-state changes (Escape, or the close after a save). */
  onOpenChange: (isOpen: boolean) => void;
  /** The session API client. */
  apiClient: ApiClient;
  /** The loaded card the photo is replaced on. */
  card: ReceiptCardDetail;
  /** Refreshes the card screen after a successful replacement. */
  onReplaced: () => void;
}

/**
 * The controlled replacement sheet over the card screen.
 *
 * @param props The open state, the session client, the card, the refresh
 *   callback.
 * @returns The FormBottomSheet frame over the replacement form; the form
 *   mounts fresh on every opening.
 */
function PhotoReplaceSheet({
  isOpen,
  onOpenChange,
  apiClient,
  card,
  onReplaced,
}: PhotoReplaceSheetProps) {
  return (
    <FormBottomSheet isOpen={isOpen} onOpenChange={onOpenChange} label="Заменить фото">
      {isOpen ? (
        <PhotoReplaceForm
          apiClient={apiClient}
          receiptId={card.id}
          hasCurrentPhoto={card.photoPath !== null}
          onSaved={() => onOpenChange(false)}
          onReplaced={onReplaced}
        />
      ) : null}
    </FormBottomSheet>
  );
}

/** Props of the replacement form inside the sheet. */
interface PhotoReplaceFormProps {
  /** The session API client. */
  apiClient: ApiClient;
  /** The card the photo is replaced on. */
  receiptId: number;
  /** Whether the card currently has a photo (drives the supporting line). */
  hasCurrentPhoto: boolean;
  /** Closes the sheet after a successful save. */
  onSaved: () => void;
  /** Refreshes the card screen after a successful replacement. */
  onReplaced: () => void;
}

/**
 * The replacement form: the photo field with its rule mirror and
 * preview, the error banner, and the submit button.
 *
 * @param props The session client, the card id, the current-photo flag,
 *   the close and refresh callbacks.
 * @returns The form fields, the error banner, and the submit button.
 */
function PhotoReplaceForm({
  apiClient,
  receiptId,
  hasCurrentPhoto,
  onSaved,
  onReplaced,
}: PhotoReplaceFormProps) {
  const showToast = useToast();

  const [photoStatus, setPhotoStatus] = useState<FieldStatus | undefined>(undefined);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  /** Marks or clears the photo field's inline status. */
  const reportPhotoStatus = useCallback((status: FieldStatus | undefined): void => {
    setPhotoStatus(status);
  }, []);

  // The client-side rule mirror and the preview URL: the shared hook of
  // the intake and own-media sheets (≤ MAX_PHOTO_BYTES, jpeg/png by
  // signature — the rules of server/src/domain/photos.ts).
  const { photo, setPhoto, previewUrl, cameraInputRef, handlePhotoSelected } = usePhotoSelection({
    mapFailureToMessage: mapPhotoReplaceFailureToMessage,
    reportPhotoStatus,
  });

  /**
   * Validates the draft, posts the multipart replacement, and on success
   * confirms it, refreshes the card screen, and closes the sheet.
   * Failures land in the error banner as human Russian text.
   */
  const handleSubmit = useCallback(async (): Promise<void> => {
    if (photo === null) {
      reportPhotoStatus({
        type: 'error',
        message: serverRuleMessage(mapPhotoReplaceFailureToMessage, 400, 'photo_required'),
      });
      return;
    }
    setFormError(null);
    setIsSubmitting(true);
    try {
      await submitPhotoReplacement(apiClient, receiptId, photo);
      showToast({ body: PHOTO_REPLACED_TOAST_BODY, type: 'info' });
      onSaved();
      onReplaced();
    } catch (error) {
      setFormError(mapPhotoReplaceFailureToMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  }, [apiClient, onReplaced, onSaved, photo, reportPhotoStatus, showToast]);

  return (
    <VStack gap={3}>
      <Heading level={2}>Заменить фото</Heading>
      <Text type="supporting">
        {hasCurrentPhoto
          ? 'Новый снимок заменит текущий фото карточки; старый файл удалится с диска.'
          : 'У карточки пока нет фото — новый снимок станет его фото.'}
      </Text>
      {formError !== null ? <Banner status="error" title={formError} /> : null}

      <VStack gap={2}>
        <Button
          label="Сделать снимок"
          variant="secondary"
          isDisabled={isSubmitting}
          onClick={() => cameraInputRef.current?.click()}
        />
        <FileInput
          label="Новое фото"
          isRequired
          value={photo}
          onChange={(files) => void handlePhotoSelected(files instanceof File ? files : null)}
          placeholder="Выбрать файл"
          description="Снимок или файл с устройства, до 10 МБ, JPEG или PNG"
          status={photoStatus}
          isDisabled={isSubmitting}
        />
        {photo !== null && previewUrl !== null ? (
          <Thumbnail
            src={previewUrl}
            alt="Новое фото карточки"
            label={photo.name}
            onRemove={() => setPhoto(null)}
          />
        ) : null}
      </VStack>
      <PhotoCaptureInput
        inputRef={cameraInputRef}
        onPhotoSelected={(file) => void handlePhotoSelected(file)}
      />

      <Button
        label="Сохранить"
        variant="primary"
        width="100%"
        isDisabled={isSubmitting}
        clickAction={handleSubmit}
      />
    </VStack>
  );
}