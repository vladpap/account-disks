import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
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
import { ApiError, type ApiClient } from '../api/api-client.js';
import { dataRefreshBus } from '../data/refresh-bus.js';
import {
  MAX_PHOTO_BYTES,
  PHOTO_FIELD_NAME,
  detectImageFormat,
  intakeFormSchema,
  readPhotoHeader,
} from './intake-schema.js';
import { mapIntakeFailureToMessage, messageForValidationDetail } from './intake-errors.js';

/**
 * The intake bottom sheet (issue #45, stories 15–20).
 *
 * «Поступление» records over the current screen — never as a separate
 * page (spec #19 variant B): a controlled BottomSheet with
 * purpose="form" (Escape only; scrim and swipe are blocked so entered
 * data is protected) and height="tall" (the documented setup for sheets
 * with text inputs: near-full height and the mobile-keyboard
 * accommodation).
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
 *   «Сделать снимок» button fires a hidden native file input with
 *   capture="environment" — the only raw <input> in the app, because
 *   Astryx FileInput does not expose the capture attribute and the
 *   camera needs it; upload uses the Astryx FileInput itself. The
 *   chosen photo is validated by size (≤ 10 MB) and by file signature
 *   (jpeg/png only, mirroring the server) before it is accepted, and is
 *   previewed through Thumbnail.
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

/** The справочник entry shape of GET /api/media-types. */
interface MediaTypeSummary {
  id: number;
  name: string;
}

/** The project shape of GET /api/projects (only the fields the form uses). */
interface ProjectSummary {
  id: number;
  name: string;
}

/**
 * The sentinel option value that switches the project field to inline
 * creation (story 18). Real project ids are positive integers, so this
 * string can never collide with one.
 */
const NEW_PROJECT_OPTION_VALUE = '__new_project__';

/** The confirmation toast body (story 27): the save only, never chat. */
const SAVED_TOAST_BODY = 'Запись сохранена';

/** The data-loading failure banner title. */
const REFERENCE_DATA_FAILURE_TITLE = 'Не удалось загрузить данные формы';

/** A single field's inline error state (Astryx status shape). */
interface FieldStatus {
  type: 'error';
  message: string;
}

/** The inline error states of one form render. */
type FieldStatuses = Partial<
  Record<'project' | 'newProjectName' | 'mediaType' | 'quantity' | 'photo', FieldStatus>
>;

/** The reference lists the form needs before it can be filled. */
interface ReferenceData {
  mediaTypes: MediaTypeSummary[];
  projects: ProjectSummary[];
}

/** The photo rule messages reuse the error mapping; build them once. */
function serverRuleMessage(status: number, code: string): string {
  return mapIntakeFailureToMessage(new ApiError(status, code, ''));
}

/**
 * The intake bottom sheet: purpose="form", height="tall", over the
 * current screen.
 *
 * The sheet keeps its children mounted while closed, so every opening
 * must start from a fresh draft: the form remounts with a new key the
 * moment the sheet opens (a render-phase state adjustment, so the fresh
 * form is what the opening animation shows).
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
  const [wasOpen, setWasOpen] = useState(isOpen);
  const [formKey, setFormKey] = useState(0);
  if (isOpen && !wasOpen) {
    setWasOpen(true);
    setFormKey((key) => key + 1);
  }
  if (!isOpen && wasOpen) {
    setWasOpen(false);
  }

  return (
    <BottomSheet
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      label="Поступление"
      purpose="form"
      height="tall"
      padding={4}
    >
      {isOpen ? (
        <IntakeForm
          key={formKey}
          apiClient={apiClient}
          currentProjectId={currentProjectId}
          onSaved={() => onOpenChange(false)}
        />
      ) : null}
    </BottomSheet>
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

  const [referenceData, setReferenceData] = useState<ReferenceData | null>(null);
  const [referenceDataError, setReferenceDataError] = useState<string | null>(null);
  const [isLoadingReferenceData, setIsLoadingReferenceData] = useState(true);

  // Story 16: opening from the open project screen pre-fills the project.
  const [projectSelection, setProjectSelection] = useState<string>(
    currentProjectId === null ? '' : String(currentProjectId),
  );
  const [newProjectName, setNewProjectName] = useState('');
  const [mediaTypeSelection, setMediaTypeSelection] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [naming, setNaming] = useState('');
  const [intakeNote, setIntakeNote] = useState('');

  const [photo, setPhoto] = useState<File | null>(null);
  const [fieldStatuses, setFieldStatuses] = useState<FieldStatuses>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // The camera capture input: Astryx FileInput does not expose the
  // capture attribute, and the mobile camera needs it (see module doc).
  const cameraInputRef = useRef<HTMLInputElement>(null);

  /**
   * Loads the справочник of media types and the project list the moment
   * the form mounts; a failure keeps the form unusable but retryable.
   */
  const loadReferenceData = useCallback(async (): Promise<void> => {
    setIsLoadingReferenceData(true);
    setReferenceDataError(null);
    try {
      const [mediaTypes, projects] = await Promise.all([
        apiClient.request<MediaTypeSummary[]>('/api/media-types'),
        apiClient.request<ProjectSummary[]>('/api/projects'),
      ]);
      setReferenceData({ mediaTypes, projects });
    } catch (error) {
      setReferenceDataError(mapIntakeFailureToMessage(error));
    } finally {
      setIsLoadingReferenceData(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadReferenceData();
  }, [loadReferenceData]);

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

  /**
   * Accepts a chosen photo only when it passes the client-side mirror of
   * the server photo rules: ≤ 10 MB and a jpeg/png file signature. The
   * server stays the source of truth; this pre-check exists so the user
   * sees the Russian reason immediately instead of after a round trip.
   *
   * @param selectedFile The chosen file, or null when selection was cleared.
   */
  const handlePhotoSelected = useCallback(async (selectedFile: File | null): Promise<void> => {
    setFieldStatuses((current) => ({ ...current, photo: undefined }));
    if (selectedFile === null) {
      setPhoto(null);
      return;
    }
    if (selectedFile.size > MAX_PHOTO_BYTES) {
      setPhoto(null);
      setFieldStatuses((current) => ({
        ...current,
        photo: { type: 'error', message: serverRuleMessage(413, 'photo_too_large') },
      }));
      return;
    }
    const headerBytes = await readPhotoHeader(selectedFile);
    if (detectImageFormat(headerBytes) === null) {
      setPhoto(null);
      setFieldStatuses((current) => ({
        ...current,
        photo: { type: 'error', message: serverRuleMessage(400, 'photo_unsupported_type') },
      }));
      return;
    }
    setPhoto(selectedFile);
  }, []);

  /**
   * Turns client-side zod issues into inline field statuses; the
   * exactly-one-project rule has no field path and becomes a form error.
   *
   * @param issues The zod issues of the failed parse.
   */
  const applyValidationIssues = useCallback((issues: readonly { path: readonly unknown[] }[]): void => {
    const nextStatuses: FieldStatuses = {};
    let formLevelMessage: string | null = null;
    for (const issue of issues) {
      const rawPath = issue.path[0];
      const path = typeof rawPath === 'string' ? rawPath : '';
      if (path === '') {
        formLevelMessage = messageForValidationDetail('');
        continue;
      }
      const field =
        path === 'projectName'
          ? 'newProjectName'
          : path === 'mediaTypeId'
            ? 'mediaType'
            : path === 'projectId'
              ? 'project'
              : path === 'quantity'
                ? 'quantity'
                : undefined;
      if (field !== undefined) {
        nextStatuses[field] = { type: 'error', message: messageForValidationDetail(path) };
      }
    }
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
        photo: { type: 'error', message: serverRuleMessage(400, 'photo_required') },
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
      // Decision #5: confirm the save (never chat delivery) and refresh
      // the summary and lists immediately through the bus the screens
      // subscribe to.
      showToast({ body: SAVED_TOAST_BODY, type: 'info' });
      dataRefreshBus.emit();
      onSaved();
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
    () => [
      ...(referenceData?.projects ?? []).map((project) => ({
        value: String(project.id),
        label: project.name,
      })),
      { value: NEW_PROJECT_OPTION_VALUE, label: 'Новый проект…' },
    ],
    [referenceData],
  );

  const mediaTypeOptions = useMemo(
    () => (referenceData?.mediaTypes ?? []).map((mediaType) => ({
      value: String(mediaType.id),
      label: mediaType.name,
    })),
    [referenceData],
  );

  const isSubmitDisabled =
    isSubmitting || referenceData === null || referenceDataError !== null;

  return (
    <VStack gap={3}>
      <Heading level={2}>Поступление</Heading>
      {referenceDataError !== null ? (
        <Banner
          status="error"
          title={REFERENCE_DATA_FAILURE_TITLE}
          description={referenceDataError}
          endContent={
            <Button
              label="Повторить"
              variant="secondary"
              size="sm"
              onClick={() => void loadReferenceData()}
            />
          }
        />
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
      {/* The camera capture input: the only raw <input> in the app, kept
          functional and invisible. Astryx FileInput does not expose the
          capture attribute; without it the phone opens a picker instead
          of the camera (issue #45, story 19). */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/jpeg,image/png"
        capture="environment"
        hidden
        onChange={(event) => {
          const selectedFile = event.target.files?.[0] ?? null;
          void handlePhotoSelected(selectedFile);
          // Reset so picking the same file again still fires onChange.
          event.target.value = '';
        }}
      />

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