import { useCallback, useMemo, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { FileInput } from '@astryxdesign/core/FileInput';
import { VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Thumbnail } from '@astryxdesign/core/Thumbnail';
import { useToast } from '@astryxdesign/core/Toast';
import type { ApiClient } from '../api/api-client.js';
import {
  PHOTO_FIELD_NAME,
  ownMediaFormSchema,
} from './own-media-schema.js';
import { mapOwnMediaFailureToMessage, messageForOwnMediaValidationDetail } from './own-media-errors.js';
import {
  confirmSuccessfulSave,
  collectValidationFieldStatuses,
  mediaTypeSelectorOptions,
  projectSelectorOptions,
  type FieldStatus,
  type FieldStatuses,
} from '../forms/form-data.js';
import { PhotoCaptureInput, ReferenceDataErrorBanner } from '../forms/form-fields.js';
import { FormBottomSheet } from '../forms/form-sheet.js';
import { usePhotoSelection } from '../forms/use-photo-selection.js';
import { useReferenceData } from '../forms/use-reference-data.js';

/**
 * The own-media bottom sheet (issue #46, story 24).
 *
 * «Свои носители» — the second floating-panel button — records media
 * from the own stock over the current screen, never as a separate page
 * (spec #19 variant B). The card is born «отдан заказчику»: the server
 * stamps handoverDate and the author, while intakeDate and naming stay
 * null (server/src/domain/receipts.ts createOwnMediaReceipt).
 *
 * The sheet frame (FormBottomSheet: purpose="form", height="tall",
 * fresh draft per opening) and the shared form mechanics (reference
 * data, photo selection, validation cascade, save confirmation) live in
 * web/src/forms; this sheet keeps the own-media field set and its
 * endpoint.
 *
 * The form is SHORT in fields, not in height:
 * - media type: chosen from the справочник (GET /api/media-types);
 * - quantity: ≥ 1;
 * - project: from existing projects ONLY (GET /api/projects) — «свои
 *   носители не привязываются к новому проекту» (story 24), so there is
 *   no inline project creation; opening from the open project screen
 *   pre-fills that project, mirroring the intake sheet (story 16);
 * - заметка отдачи: optional;
 * - photo: OPTIONAL (story 24, решение #7) — no photo_required check;
 * - no именование field: own media never fills naming (docs/data-model).
 *
 * Sheet height decision (documented per the ticket): purpose="form" +
 * height="tall", the same documented setup as the intake sheet (#45).
 * The form's «shortness» is its field set (fewer fields, fewer taps —
 * «записываются как отданные за несколько тапов»), not a smaller height
 * budget: the form contains text-entry controls (Количество, Заметка
 * отдачи), and the BottomSheet docs prescribe 'tall' for sheets with
 * text-entry controls — it is the only height with mobile-keyboard
 * accommodation (the sheet scrolls each focused control above the
 * keyboard). purpose="form" protects the entered data: Escape only,
 * scrim clicks and swipes blocked.
 *
 * Photo mechanism: the intake sheet's (#45), reused through the shared
 * forms module — a «Сделать снимок» button fires the hidden native
 * camera input (the codebase's one documented raw <input> exception),
 * upload uses the Astryx FileInput itself, and the chosen photo is
 * validated by size (≤ 10 MB) and file signature (jpeg/png only) before
 * it is accepted, previewed through Thumbnail.
 *
 * Submission posts POST /api/receipts/own-media as multipart with the
 * photo part named exactly "photo" (PHOTO_FIELD_NAME). Rejected actions
 * surface through mapOwnMediaFailureToMessage (story 25) — never the
 * server's English text, never a promise of chat delivery. On success:
 * the «Запись сохранена» toast, an immediate dataRefreshBus emit so the
 * summary and lists refetch (решение #5), and the sheet closes.
 */

/** Props of the own-media sheet. */
export interface OwnMediaSheetProps {
  /** The session API client; every request carries the initData header. */
  apiClient: ApiClient;
  /** Whether the sheet is open (controlled by the action overlays). */
  isOpen: boolean;
  /** Reports open-state changes (Escape, or the close after a save). */
  onOpenChange: (isOpen: boolean) => void;
  /** The project id of the open project screen, or null on main. */
  currentProjectId: number | null;
}

/** Props of the own-media form inside the sheet. */
interface OwnMediaFormProps {
  apiClient: ApiClient;
  currentProjectId: number | null;
  /** Called after a successful save; closes the sheet. */
  onSaved: () => void;
}

/** The inline error states of one own-media form render. */
type OwnMediaFieldStatuses = FieldStatuses<'project' | 'mediaType' | 'quantity' | 'photo'>;

/** Maps the zod issue paths to the own-media form's field names. */
const FIELD_KEY_BY_VALIDATION_PATH: Readonly<
  Record<string, 'mediaType' | 'project' | 'quantity'>
> = {
  mediaTypeId: 'mediaType',
  projectId: 'project',
  quantity: 'quantity',
};

/**
 * The own-media bottom sheet: the shared FormBottomSheet frame over the
 * current screen.
 *
 * @param props The API client, open state, and the open project's id.
 * @returns The controlled own-media sheet.
 */
export function OwnMediaSheet({
  apiClient,
  isOpen,
  onOpenChange,
  currentProjectId,
}: OwnMediaSheetProps) {
  return (
    <FormBottomSheet isOpen={isOpen} onOpenChange={onOpenChange} label="Свои носители">
      {isOpen ? (
        <OwnMediaForm
          apiClient={apiClient}
          currentProjectId={currentProjectId}
          onSaved={() => onOpenChange(false)}
        />
      ) : null}
    </FormBottomSheet>
  );
}

/**
 * The own-media form: reference data loads on mount, the fields validate
 * against the mirrored zod schema, and the multipart submission posts to
 * POST /api/receipts/own-media.
 *
 * @param props The API client, the open project's id, the save callback.
 * @returns The form fields, the error banners, and the submit button.
 */
function OwnMediaForm({ apiClient, currentProjectId, onSaved }: OwnMediaFormProps) {
  const showToast = useToast();

  const {
    referenceData,
    referenceDataError,
    isLoadingReferenceData,
    reloadReferenceData,
  } = useReferenceData(apiClient, mapOwnMediaFailureToMessage);

  // Opening from the open project screen pre-fills the project, mirroring
  // the intake sheet (story 16): own media still picks from existing
  // projects only, the pre-fill just saves one tap.
  const [projectSelection, setProjectSelection] = useState<string>(
    currentProjectId === null ? '' : String(currentProjectId),
  );
  const [mediaTypeSelection, setMediaTypeSelection] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [handoverNote, setHandoverNote] = useState('');

  const [fieldStatuses, setFieldStatuses] = useState<OwnMediaFieldStatuses>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  /** Marks or clears the photo field's inline status. */
  const reportPhotoStatus = useCallback((status: FieldStatus | undefined): void => {
    setFieldStatuses((current) => ({ ...current, photo: status }));
  }, []);

  const { photo, setPhoto, previewUrl, cameraInputRef, handlePhotoSelected } = usePhotoSelection({
    mapFailureToMessage: mapOwnMediaFailureToMessage,
    reportPhotoStatus,
  });

  /**
   * Turns client-side zod issues into inline field statuses. The
   * own-media schema has no form-level rule (no project-name refine),
   * so a form-level message can only come from an unknown server rule.
   *
   * @param issues The zod issues of the failed parse.
   */
  const applyValidationIssues = useCallback((issues: readonly { path: readonly unknown[] }[]): void => {
    const { fieldStatuses: nextStatuses, formLevelMessage } = collectValidationFieldStatuses(
      issues,
      FIELD_KEY_BY_VALIDATION_PATH,
      messageForOwnMediaValidationDetail,
    );
    setFieldStatuses(nextStatuses);
    if (formLevelMessage !== null) {
      setFormError(formLevelMessage);
    }
  }, []);

  /**
   * Validates the draft, posts the multipart own-media form, and on
   * success confirms the save, signals the refresh bus, and closes the
   * sheet. Failures land in the form error banner as human Russian text.
   */
  const handleSubmit = useCallback(async (): Promise<void> => {
    setFormError(null);
    setFieldStatuses({});

    const rawForm: Record<string, string> = {
      projectId: projectSelection,
      mediaTypeId: mediaTypeSelection,
      quantity,
      handoverNote,
    };

    const parseResult = ownMediaFormSchema.safeParse(rawForm);
    if (!parseResult.success) {
      applyValidationIssues(parseResult.error.issues);
      return;
    }

    const formData = new FormData();
    formData.append('projectId', String(parseResult.data.projectId));
    formData.append('mediaTypeId', String(parseResult.data.mediaTypeId));
    formData.append('quantity', String(parseResult.data.quantity));
    formData.append('handoverNote', handoverNote);
    // The photo part is optional (story 24, решение #7): it joins the
    // submission only when one was chosen. The part name is exactly
    // "photo" (PHOTO_FIELD_NAME); the server rejects any other name.
    if (photo !== null) {
      formData.append(PHOTO_FIELD_NAME, photo, photo.name);
    }

    setIsSubmitting(true);
    try {
      await apiClient.request<unknown>('/api/receipts/own-media', { method: 'POST', body: formData });
      confirmSuccessfulSave(showToast, onSaved);
    } catch (error) {
      setFormError(mapOwnMediaFailureToMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  }, [
    apiClient,
    applyValidationIssues,
    handoverNote,
    mediaTypeSelection,
    onSaved,
    photo,
    projectSelection,
    quantity,
    showToast,
  ]);

  // Existing projects only: «свои носители не привязываются к новому
  // проекту» (story 24) — the option list has no inline-creation entry.
  const projectOptions = useMemo(() => projectSelectorOptions(referenceData), [referenceData]);

  const mediaTypeOptions = useMemo(() => mediaTypeSelectorOptions(referenceData), [referenceData]);

  const isSubmitDisabled =
    isSubmitting || referenceData === null || referenceDataError !== null;

  return (
    <VStack gap={3}>
      <Heading level={2}>Свои носители</Heading>
      {referenceDataError !== null ? (
        <ReferenceDataErrorBanner message={referenceDataError} onRetry={() => void reloadReferenceData()} />
      ) : null}
      {formError !== null ? <Banner status="error" title={formError} /> : null}

      <VStack gap={2}>
        <Button
          label="Сделать снимок"
          variant="secondary"
          isDisabled={isSubmitting}
          onClick={() => cameraInputRef.current?.click()}
        />
        <FileInput
          label="Фото"
          isOptional
          value={photo}
          onChange={(files) => void handlePhotoSelected(files instanceof File ? files : null)}
          placeholder="Выбрать файл"
          description="По желанию: снимок или файл с устройства, до 10 МБ, JPEG или PNG"
          status={fieldStatuses.photo}
          isDisabled={isSubmitting}
        />
        {photo !== null && previewUrl !== null ? (
          <Thumbnail
            src={previewUrl}
            alt="Фото своих носителей"
            label={photo.name}
            onRemove={() => setPhoto(null)}
          />
        ) : null}
      </VStack>
      <PhotoCaptureInput inputRef={cameraInputRef} onPhotoSelected={(file) => void handlePhotoSelected(file)} />

      <Selector
        label="Проект"
        isRequired
        options={projectOptions}
        value={projectSelection}
        onChange={setProjectSelection}
        placeholder="Выберите проект"
        isLoading={isLoadingReferenceData}
        status={fieldStatuses.project}
        width="100%"
      />

      <Selector
        label="Тип носителя"
        isRequired
        options={mediaTypeOptions}
        value={mediaTypeSelection}
        onChange={setMediaTypeSelection}
        placeholder="Выберите тип"
        isLoading={isLoadingReferenceData}
        status={fieldStatuses.mediaType}
        width="100%"
      />

      <TextInput
        label="Количество"
        isRequired
        inputMode="numeric"
        value={quantity}
        onChange={setQuantity}
        status={fieldStatuses.quantity}
        width="100%"
      />

      <TextArea
        label="Заметка отдачи"
        isOptional
        rows={2}
        value={handoverNote}
        onChange={setHandoverNote}
        width="100%"
      />

      <Text type="supporting">
        Карточка сохраняется сразу «отдан заказчику» — дата и автор проставляются автоматически.
      </Text>

      <Button
        label="Сохранить"
        variant="primary"
        width="100%"
        isDisabled={isSubmitDisabled}
        clickAction={handleSubmit}
      />
    </VStack>
  );
}