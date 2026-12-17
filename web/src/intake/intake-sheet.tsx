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
import { PHOTO_FIELD_NAME, intakeFormSchema } from './intake-schema.js';
import { mapIntakeFailureToMessage, messageForValidationDetail } from './intake-errors.js';
import {
  confirmSuccessfulSave,
  collectValidationFieldStatuses,
  mediaTypeSelectorOptions,
  projectSelectorOptions,
  serverRuleMessage,
  type FieldStatus,
  type FieldStatuses,
} from '../forms/form-data.js';
import { PhotoCaptureInput, ReferenceDataErrorBanner } from '../forms/form-fields.js';
import { FormBottomSheet } from '../forms/form-sheet.js';
import { usePhotoSelection } from '../forms/use-photo-selection.js';
import { useReferenceData } from '../forms/use-reference-data.js';

/**
 * The intake bottom sheet (issue #45, stories 15–20).
 *
 * «Поступление» records over the current screen — never as a separate
 * page (spec #19 variant B). The sheet frame (FormBottomSheet:
 * purpose="form", height="tall", fresh draft per opening) and the
 * shared form mechanics (reference data, photo selection, validation
 * cascade, save confirmation) live in web/src/forms; this sheet keeps
 * the intake field set and its endpoint.
 *
 * Form fields and their contracts (server/src/routes/receipts.ts is the
 * source of truth; the client zod schema mirrors it for UX only):
 * - project: pre-filled when the sheet opens from the open project
 *   screen (story 16, the route supplies the id); a new project can be
 *   created right in the form (story 18) through the «Новый проект…»
 *   option;
 * - media type: chosen from the справочник (GET /api/media-types);
 * - quantity: ≥ 1;
 * - именование and заметка поступления: optional (story 20);
 * - photo: REQUIRED (story 19, решение #7). Capture mechanism: a
 *   «Сделать снимок» button fires the hidden native camera input
 *   (forms/form-fields.tsx — the documented raw <input> exception);
 *   upload uses the Astryx FileInput itself. The chosen photo is
 *   validated by size (≤ 10 MB) and by file signature (jpeg/png only,
 *   mirroring the server) before it is accepted, and is previewed
 *   through Thumbnail.
 *
 * Submission posts POST /api/receipts as multipart with the photo part
 * named exactly "photo" (PHOTO_FIELD_NAME). Rejected actions surface
 * through mapIntakeFailureToMessage (story 25) — never the server's
 * English text, never a promise of chat delivery. On success: the
 * «Запись сохранена» toast, an immediate dataRefreshBus emit so the
 * summary and lists refetch (решение #5), and the sheet closes.
 */

/** Props of the intake sheet. */
export interface IntakeSheetProps {
  /** The session API client; every request carries the initData header. */
  apiClient: ApiClient;
  /** Whether the sheet is open (controlled by the action overlays). */
  isOpen: boolean;
  /** Reports open-state changes (Escape, or the close after a save). */
  onOpenChange: (isOpen: boolean) => void;
  /** The project id of the open project screen, or null on main (story 16). */
  currentProjectId: number | null;
}

/** Props of the intake form inside the sheet. */
interface IntakeFormProps {
  apiClient: ApiClient;
  currentProjectId: number | null;
  /** Called after a successful save; closes the sheet. */
  onSaved: () => void;
}

/** The inline error states of one intake form render. */
type IntakeFieldStatuses = FieldStatuses<
  'project' | 'newProjectName' | 'mediaType' | 'quantity' | 'photo'
>;

/**
 * The sentinel option value that switches the project field to inline
 * creation (story 18). Real project ids are positive integers, so this
 * string can never collide with one.
 */
const NEW_PROJECT_OPTION_VALUE = '__new_project__';

/** Maps the zod issue paths to the intake form's field names. */
const FIELD_KEY_BY_VALIDATION_PATH: Readonly<
  Record<string, 'newProjectName' | 'mediaType' | 'project' | 'quantity'>
> = {
  projectName: 'newProjectName',
  mediaTypeId: 'mediaType',
  projectId: 'project',
  quantity: 'quantity',
};

/**
 * The intake bottom sheet: the shared FormBottomSheet frame over the
 * current screen.
 *
 * @param props The API client, open state, and the open project's id.
 * @returns The controlled intake sheet.
 */
export function IntakeSheet({
  apiClient,
  isOpen,
  onOpenChange,
  currentProjectId,
}: IntakeSheetProps) {
  return (
    <FormBottomSheet isOpen={isOpen} onOpenChange={onOpenChange} label="Поступление">
      {isOpen ? (
        <IntakeForm
          apiClient={apiClient}
          currentProjectId={currentProjectId}
          onSaved={() => onOpenChange(false)}
        />
      ) : null}
    </FormBottomSheet>
  );
}

/**
 * The intake form: reference data loads on mount, the fields validate
 * against the mirrored zod schema, and the multipart submission posts to
 * POST /api/receipts.
 *
 * @param props The API client, the open project's id, the save callback.
 * @returns The form fields, the error banners, and the submit button.
 */
function IntakeForm({ apiClient, currentProjectId, onSaved }: IntakeFormProps) {
  const showToast = useToast();

  const {
    referenceData,
    referenceDataError,
    isLoadingReferenceData,
    reloadReferenceData,
  } = useReferenceData(apiClient, mapIntakeFailureToMessage);

  // Story 16: opening from the open project screen pre-fills the project.
  const [projectSelection, setProjectSelection] = useState<string>(
    currentProjectId === null ? '' : String(currentProjectId),
  );
  const [newProjectName, setNewProjectName] = useState('');
  const [mediaTypeSelection, setMediaTypeSelection] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [naming, setNaming] = useState('');
  const [intakeNote, setIntakeNote] = useState('');

  const [fieldStatuses, setFieldStatuses] = useState<IntakeFieldStatuses>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  /** Marks or clears the photo field's inline status. */
  const reportPhotoStatus = useCallback((status: FieldStatus | undefined): void => {
    setFieldStatuses((current) => ({ ...current, photo: status }));
  }, []);

  const { photo, setPhoto, previewUrl, cameraInputRef, handlePhotoSelected } = usePhotoSelection({
    mapFailureToMessage: mapIntakeFailureToMessage,
    reportPhotoStatus,
  });

  /**
   * Turns client-side zod issues into inline field statuses; the
   * exactly-one-project rule has no field path and becomes a form error.
   *
   * @param issues The zod issues of the failed parse.
   */
  const applyValidationIssues = useCallback((issues: readonly { path: readonly unknown[] }[]): void => {
    const { fieldStatuses: nextStatuses, formLevelMessage } = collectValidationFieldStatuses(
      issues,
      FIELD_KEY_BY_VALIDATION_PATH,
      messageForValidationDetail,
    );
    setFieldStatuses(nextStatuses);
    if (formLevelMessage !== null) {
      setFormError(formLevelMessage);
    }
  }, []);

  /**
   * Validates the draft, posts the multipart intake, and on success
   * confirms the save, signals the refresh bus, and closes the sheet.
   * Failures land in the form error banner as human Russian text.
   */
  const handleSubmit = useCallback(async (): Promise<void> => {
    if (photo === null) {
      setFieldStatuses((current) => ({
        ...current,
        photo: {
          type: 'error',
          message: serverRuleMessage(mapIntakeFailureToMessage, 400, 'photo_required'),
        },
      }));
      return;
    }
    setFormError(null);
    setFieldStatuses({});

    const rawForm: Record<string, string> = {
      mediaTypeId: mediaTypeSelection,
      quantity,
      naming,
      intakeNote,
    };
    if (projectSelection === NEW_PROJECT_OPTION_VALUE) {
      rawForm.projectName = newProjectName;
    } else if (projectSelection !== '') {
      rawForm.projectId = projectSelection;
    }

    const parseResult = intakeFormSchema.safeParse(rawForm);
    if (!parseResult.success) {
      applyValidationIssues(parseResult.error.issues);
      return;
    }

    const formData = new FormData();
    if (parseResult.data.projectId !== undefined) {
      formData.append('projectId', String(parseResult.data.projectId));
    }
    if (parseResult.data.projectName !== undefined) {
      formData.append('projectName', parseResult.data.projectName);
    }
    formData.append('mediaTypeId', String(parseResult.data.mediaTypeId));
    formData.append('quantity', String(parseResult.data.quantity));
    formData.append('naming', naming);
    formData.append('intakeNote', intakeNote);
    // The photo part name is exactly "photo" (PHOTO_FIELD_NAME); the
    // server rejects any other file part name.
    formData.append(PHOTO_FIELD_NAME, photo, photo.name);

    setIsSubmitting(true);
    try {
      await apiClient.request<unknown>('/api/receipts', { method: 'POST', body: formData });
      confirmSuccessfulSave(showToast, onSaved);
    } catch (error) {
      setFormError(mapIntakeFailureToMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  }, [
    apiClient,
    applyValidationIssues,
    intakeNote,
    mediaTypeSelection,
    naming,
    newProjectName,
    onSaved,
    photo,
    projectSelection,
    quantity,
    showToast,
  ]);

  const projectOptions = useMemo(
    () =>
      projectSelectorOptions(referenceData, {
        value: NEW_PROJECT_OPTION_VALUE,
        label: 'Новый проект…',
      }),
    [referenceData],
  );

  const mediaTypeOptions = useMemo(() => mediaTypeSelectorOptions(referenceData), [referenceData]);

  const isSubmitDisabled =
    isSubmitting || referenceData === null || referenceDataError !== null;

  return (
    <VStack gap={3}>
      <Heading level={2}>Поступление</Heading>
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
          isRequired
          value={photo}
          onChange={(files) => void handlePhotoSelected(files instanceof File ? files : null)}
          placeholder="Выбрать файл"
          description="Снимок или файл с устройства, до 10 МБ, JPEG или PNG"
          status={fieldStatuses.photo}
          isDisabled={isSubmitting}
        />
        {photo !== null && previewUrl !== null ? (
          <Thumbnail
            src={previewUrl}
            alt="Фото поступления"
            label={photo.name}
            onRemove={() => setPhoto(null)}
          />
        ) : null}
      </VStack>
      <PhotoCaptureInput inputRef={cameraInputRef} onPhotoSelected={(file) => void handlePhotoSelected(file)} />

      <VStack gap={2}>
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
        {projectSelection === NEW_PROJECT_OPTION_VALUE ? (
          <TextInput
            label="Название проекта"
            isRequired
            value={newProjectName}
            onChange={setNewProjectName}
            status={fieldStatuses.newProjectName}
            width="100%"
          />
        ) : null}
      </VStack>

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

      <TextInput
        label="Именование"
        isOptional
        value={naming}
        onChange={setNaming}
        width="100%"
      />

      <TextArea
        label="Заметка поступления"
        isOptional
        rows={2}
        value={intakeNote}
        onChange={setIntakeNote}
        width="100%"
      />

      <Text type="supporting">Дата и автор проставляются автоматически.</Text>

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