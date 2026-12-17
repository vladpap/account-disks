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
  ownMediaFormSchema,
  readPhotoHeader,
} from './own-media-schema.js';
import { mapOwnMediaFailureToMessage, messageForOwnMediaValidationDetail } from './own-media-errors.js';

/**
 * The own-media bottom sheet (issue #46, story 24).
 *
 * «Свои носители» — the second floating-panel button — records media
 * from the own stock over the current screen, never as a separate page
 * (spec #19 variant B). The card is born «отдан заказчику»: the server
 * stamps handoverDate and the author, while intakeDate and naming stay
 * null (server/src/domain/receipts.ts createOwnMediaReceipt).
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
 * Photo mechanism: the intake sheet's (#45), reused — a «Сделать
 * снимок» button fires a hidden native file input with
 * capture="environment" (the codebase's one documented raw <input>
 * exception; Astryx FileInput does not expose the capture attribute),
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
type FieldStatuses = Partial<Record<'project' | 'mediaType' | 'quantity' | 'photo', FieldStatus>>;

/** The reference lists the form needs before it can be filled. */
interface ReferenceData {
  mediaTypes: MediaTypeSummary[];
  projects: ProjectSummary[];
}

/** The photo rule messages reuse the error mapping; build them once. */
function serverRuleMessage(status: number, code: string): string {
  return mapOwnMediaFailureToMessage(new ApiError(status, code, ''));
}

/**
 * The own-media bottom sheet: purpose="form", height="tall", over the
 * current screen.
 *
 * The sheet keeps its children mounted while closed, so every opening
 * must start from a fresh draft: the form remounts with a new key the
 * moment the sheet opens (a render-phase state adjustment, so the fresh
 * form is what the opening animation shows).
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
      label="Свои носители"
      purpose="form"
      height="tall"
      padding={4}
    >
      {isOpen ? (
        <OwnMediaForm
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
 * The own-media form: reference data loads on mount, the fields validate
 * against the mirrored zod schema, and the multipart submission posts to
 * POST /api/receipts/own-media.
 *
 * @param props The API client, the open project's id, the save callback.
 * @returns The form fields, the error banners, and the submit button.
 */
function OwnMediaForm({ apiClient, currentProjectId, onSaved }: OwnMediaFormProps) {
  const showToast = useToast();

  const [referenceData, setReferenceData] = useState<ReferenceData | null>(null);
  const [referenceDataError, setReferenceDataError] = useState<string | null>(null);
  const [isLoadingReferenceData, setIsLoadingReferenceData] = useState(true);

  // Opening from the open project screen pre-fills the project, mirroring
  // the intake sheet (story 16): own media still picks from existing
  // projects only, the pre-fill just saves one tap.
  const [projectSelection, setProjectSelection] = useState<string>(
    currentProjectId === null ? '' : String(currentProjectId),
  );
  const [mediaTypeSelection, setMediaTypeSelection] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [handoverNote, setHandoverNote] = useState('');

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
      setReferenceDataError(mapOwnMediaFailureToMessage(error));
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
   * The photo itself is OPTIONAL (story 24, решение #7): clearing the
   * selection simply leaves it out of the submission.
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
   * Turns client-side zod issues into inline field statuses. The
   * own-media schema has no form-level rule (no project-name refine),
   * so a form-level message can only come from an unknown server rule.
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
        formLevelMessage = messageForOwnMediaValidationDetail('');
        continue;
      }
      const field =
        path === 'mediaTypeId'
          ? 'mediaType'
          : path === 'projectId'
            ? 'project'
            : path === 'quantity'
              ? 'quantity'
              : undefined;
      if (field !== undefined) {
        nextStatuses[field] = { type: 'error', message: messageForOwnMediaValidationDetail(path) };
      }
    }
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
      // Decision #5: confirm the save (never chat delivery) and refresh
      // the summary and lists immediately through the bus the screens
      // subscribe to.
      showToast({ body: SAVED_TOAST_BODY, type: 'info' });
      dataRefreshBus.emit();
      onSaved();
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
  const projectOptions = useMemo(
    () =>
      (referenceData?.projects ?? []).map((project) => ({
        value: String(project.id),
        label: project.name,
      })),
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
      <Heading level={2}>Свои носители</Heading>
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
      {/* The camera capture input: the codebase's one documented raw
          <input> exception (issue #45), kept functional and invisible.
          Astryx FileInput does not expose the capture attribute; without
          it the phone opens a picker instead of the camera (story 24). */}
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