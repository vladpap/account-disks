import { useCallback, useState } from 'react';
import type { ISODateString } from '@astryxdesign/core/Calendar';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { DateInput } from '@astryxdesign/core/DateInput';
import { VStack } from '@astryxdesign/core/Layout';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Heading, Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import type { ApiClient } from '../../../api/api-client.js';
import type { ReceiptCardDetail } from '../../../api/types.js';
import {
  collectValidationFieldStatuses,
  confirmSuccessfulSave,
  mediaTypeSelectorOptions,
  projectSelectorOptions,
  type FieldStatuses,
} from '../../../forms/form-data.js';
import { ReferenceDataErrorBanner } from '../../../forms/form-fields.js';
import { FormBottomSheet } from '../../../forms/form-sheet.js';
import { useReferenceData } from '../../../forms/use-reference-data.js';
import { buildReceiptEditBody, initialReceiptEditDraft, type ReceiptEditDraft } from './receipt-edit-body.js';
import { mapReceiptEditFailureToMessage, messageForReceiptEditValidation } from './receipt-edit-errors.js';
import { receiptEditBodySchema } from './receipt-edit-schema.js';

/**
 * The card-correction bottom sheet (issue #51, spec #20 stories 4–6).
 *
 * «Исправить» opens from the admin card screen's header action slot
 * and settles OVER the screen as a bottom sheet — the repo's established
 * sheet pattern: the shared FormBottomSheet frame (purpose="form",
 * height="tall", fresh draft on every opening) over the current screen,
 * never a separate page.
 *
 * Every correctable field of the card is editable, including the
 * business dates (решения #3, #7): the тип носителя and the проект pick
 * from the справочники (loaded by useReferenceData, the same hook the
 * intake and own-media sheets use), the количество is a whole number,
 * the именование and both заметки are text, and both dates are
 * DateInputs in the server's business-date format (format=
 * "system_date", 'YYYY-MM-DD').
 *
 * The two server limitations are reflected in the form itself:
 * - dates are correctable but NOT clearable (server/src/routes/
 *   receipts.ts, documented limitation): the date inputs carry no clear
 *   affordance, and an empty date never enters the PATCH body (the
 *   builder in receipt-edit-body.ts) — a date the administrator leaves
 *   alone travels unchanged and writes no journal row;
 * - an own-media card keeps intakeDate and naming empty (the server's
 *   shape guard): the form hides both fields for an own-media card and
 *   the builder never sends them (receipt-edit-body.ts), with a
 *   supporting line explaining why.
 *
 * Submission: the draft goes through the client zod mirror of the
 * server body (receipt-edit-schema.ts — UX duplication only, the server
 * stays the source of truth), then PATCH /api/receipts/:id as JSON —
 * the handover sheet's submit pattern. Every changed field lands in the
 * card's change journal as its own «было → стало» row with the author
 * and the time (the server's domain operation #28 — the form sends
 * nothing else). Rejected saves surface through
 * mapReceiptEditFailureToMessage (human Russian copy, never the
 * server's English text). On success the «Запись сохранена» toast, the
 * dataRefreshBus emit, and the close callback run through
 * confirmSuccessfulSave — the card screen refetches through the bus
 * (its useScreenData subscription), so the updated card AND the updated
 * journal show immediately (решение #5; the acceptance «После сохранения
 * карточка и журнал обновляются сразу»).
 *
 * Visibility of the action: the server lets an administrator correct a
 * soft-deleted card too (server/test/receipts-edit.test.ts — «lets an
 * administrator correct a softly deleted card»; the unified administrator
 * rule in domain/receipts.ts), so the form offers the correction for
 * deleted cards as well — the screen's «Удалён» marker next to the title
 * is the context.
 */

/** The inline field statuses of the correction form (one per field). */
type ReceiptEditFieldStatuses = FieldStatuses<keyof ReceiptEditDraft>;

/** Maps a validation detail path to the form's field name (identity). */
const FIELD_KEY_BY_VALIDATION_PATH: Record<string, keyof ReceiptEditDraft> = {
  mediaTypeId: 'mediaTypeId',
  quantity: 'quantity',
  projectId: 'projectId',
  naming: 'naming',
  intakeDate: 'intakeDate',
  intakeNote: 'intakeNote',
  handoverDate: 'handoverDate',
  handoverNote: 'handoverNote',
};

/** Props of the correction sheet. */
export interface ReceiptEditSheetProps {
  /** The session API client; every request carries the initData header. */
  apiClient: ApiClient;
  /** The card being corrected (GET /api/receipts/:id detail answer). */
  card: ReceiptCardDetail;
  /** Whether the sheet is open (controlled by the action component). */
  isOpen: boolean;
  /** Reports open-state changes (Escape, or the close after a save). */
  onOpenChange: (isOpen: boolean) => void;
  /** Called after a successful save (the screen-side refresh hook). */
  onSaved: () => void;
}

/**
 * The controlled correction sheet: the shared FormBottomSheet frame
 * over the card screen; every opening remounts the form as a fresh
 * draft pre-filled from the card.
 *
 * @param props The API client, the card, the open state, and the
 *   open-state and save callbacks.
 * @returns The controlled correction sheet.
 */
export function ReceiptEditSheet({
  apiClient,
  card,
  isOpen,
  onOpenChange,
  onSaved,
}: ReceiptEditSheetProps) {
  return (
    <FormBottomSheet isOpen={isOpen} onOpenChange={onOpenChange} label="Исправление карточки">
      {isOpen ? (
        <ReceiptEditForm
          apiClient={apiClient}
          card={card}
          // After a successful save the sheet closes AND reports the
          // save upward: confirmSuccessfulSave runs the toast and the
          // dataRefreshBus emit first, then this callback, so the screen
          // refetches through both the bus and its own retry (React
          // batches the two refetch signals into one).
          onSaved={() => {
            onOpenChange(false);
            onSaved();
          }}
        />
      ) : null}
    </FormBottomSheet>
  );
}

/** Props of the correction form inside the sheet. */
interface ReceiptEditFormProps {
  apiClient: ApiClient;
  card: ReceiptCardDetail;
  /** Called after a successful save; closes the sheet. */
  onSaved: () => void;
}

/**
 * The correction form: every editable field of the card, pre-filled
 * from it, and the JSON PATCH submission.
 *
 * @param props The API client, the card being corrected, the save callback.
 * @returns The fields, the error banners, and the submit button.
 */
function ReceiptEditForm({ apiClient, card, onSaved }: ReceiptEditFormProps) {
  const showToast = useToast();
  const isOwnMedia = card.kind === 'own_media';

  const [draft, setDraft] = useState<ReceiptEditDraft>(() => initialReceiptEditDraft(card));
  const [fieldStatuses, setFieldStatuses] = useState<ReceiptEditFieldStatuses>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const {
    referenceData,
    referenceDataError,
    isLoadingReferenceData,
    reloadReferenceData,
  } = useReferenceData(apiClient, mapReceiptEditFailureToMessage);

  const mediaTypeOptions = mediaTypeSelectorOptions(referenceData);
  const projectOptions = projectSelectorOptions(referenceData);

  /**
   * Validates the draft against the client mirror of the server body
   * schema, PATCHes the JSON correction, and on success confirms the
   * save, signals the refresh bus, and closes the sheet. Client-side
   * validation issues mark their fields inline; rejected requests land
   * in the form error banner as human Russian text.
   */
  const handleSubmit = useCallback(async (): Promise<void> => {
    setFormError(null);

    const parseResult = receiptEditBodySchema.safeParse(buildReceiptEditBody(card, draft));
    if (!parseResult.success) {
      const { fieldStatuses: nextStatuses, formLevelMessage } = collectValidationFieldStatuses(
        parseResult.error.issues,
        FIELD_KEY_BY_VALIDATION_PATH,
        messageForReceiptEditValidation,
      );
      setFieldStatuses(nextStatuses);
      setFormError(formLevelMessage);
      return;
    }

    setFieldStatuses({});
    setIsSubmitting(true);
    try {
      await apiClient.request<unknown>(`/api/receipts/${card.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parseResult.data),
      });
      // Decision #5: confirm the save (never chat delivery); the bus
      // emit refetches every subscribed screen — the card screen shows
      // the updated card and the updated journal immediately.
      confirmSuccessfulSave(showToast, onSaved);
    } catch (error) {
      setFormError(mapReceiptEditFailureToMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  }, [apiClient, card, draft, onSaved, showToast]);

  // The form is unusable until the справочники load (the intake sheet's
  // rule); the selectors stay in their loading state meanwhile.
  const isSubmitDisabled =
    isSubmitting || referenceData === null || referenceDataError !== null;

  return (
    <VStack gap={3}>
      <Heading level={2}>Исправление карточки</Heading>
      <Text type="supporting">
        Каждое изменённое поле попадёт в журнал изменений отдельной строкой «было → стало».
      </Text>

      {referenceDataError !== null ? (
        <ReferenceDataErrorBanner message={referenceDataError} onRetry={() => void reloadReferenceData()} />
      ) : null}
      {formError !== null ? <Banner status="error" title={formError} /> : null}

      <Selector
        label="Тип носителя"
        isRequired
        options={mediaTypeOptions}
        value={draft.mediaTypeId}
        onChange={(value) => setDraft((current) => ({ ...current, mediaTypeId: value }))}
        placeholder="Выберите тип носителя"
        isLoading={isLoadingReferenceData}
        status={fieldStatuses.mediaTypeId}
        width="100%"
        isDisabled={isSubmitting}
      />

      <NumberInput
        label="Количество"
        isRequired
        value={draft.quantity}
        onChange={(value) => setDraft((current) => ({ ...current, quantity: value }))}
        min={1}
        isIntegerOnly
        status={fieldStatuses.quantity}
        width="100%"
        isDisabled={isSubmitting}
      />

      <Selector
        label="Проект"
        isRequired
        options={projectOptions}
        value={draft.projectId}
        onChange={(value) => setDraft((current) => ({ ...current, projectId: value }))}
        placeholder="Выберите проект"
        isLoading={isLoadingReferenceData}
        status={fieldStatuses.projectId}
        width="100%"
        isDisabled={isSubmitting}
      />

      {/* The own-media shape guard (docs/data-model.md: intake_date and
          naming stay empty for «свои носители»): the form hides both
          fields and the builder never sends them for an own-media card. */}
      {isOwnMedia ? null : (
        <>
          <TextInput
            label="Именование"
            isOptional
            value={draft.naming}
            onChange={(value) => setDraft((current) => ({ ...current, naming: value }))}
            status={fieldStatuses.naming}
            width="100%"
            isDisabled={isSubmitting}
          />
          <DateInput
            label="Дата поступления"
            // DateInput types its value as the narrow ISODateString
            // template; the draft keeps plain strings to match the
            // domain date types (api/types.ts), and every value here
            // comes back from DateInput's own onChange, so it is always
            // a valid ISO date (the main screen's rule).
            value={draft.intakeDate === '' ? undefined : (draft.intakeDate as ISODateString)}
            onChange={(value) => setDraft((current) => ({ ...current, intakeDate: value ?? '' }))}
            format="system_date"
            weekStartsOn="mon"
            status={fieldStatuses.intakeDate}
            width="100%"
            isDisabled={isSubmitting}
          />
        </>
      )}

      <TextArea
        label="Заметка поступления"
        isOptional
        rows={2}
        value={draft.intakeNote}
        onChange={(value) => setDraft((current) => ({ ...current, intakeNote: value }))}
        status={fieldStatuses.intakeNote}
        width="100%"
        isDisabled={isSubmitting}
      />

      {/* No clear affordance on either date: the server does not accept
          a cleared date (documented limitation), so the form never
          offers one. */}
      <DateInput
        label="Дата отдачи"
        value={draft.handoverDate === '' ? undefined : (draft.handoverDate as ISODateString)}
        onChange={(value) => setDraft((current) => ({ ...current, handoverDate: value ?? '' }))}
        format="system_date"
        weekStartsOn="mon"
        status={fieldStatuses.handoverDate}
        width="100%"
        isDisabled={isSubmitting}
      />

      <TextArea
        label="Заметка отдачи"
        isOptional
        rows={2}
        value={draft.handoverNote}
        onChange={(value) => setDraft((current) => ({ ...current, handoverNote: value }))}
        status={fieldStatuses.handoverNote}
        width="100%"
        isDisabled={isSubmitting}
      />

      <Text type="supporting">
        Дату можно исправить новым значением, но нельзя очистить — пустая дата не отправляется.
      </Text>
      {isOwnMedia ? (
        <Text type="supporting">
          Свои носители не имеют даты поступления и именования — эти поля не исправляются.
        </Text>
      ) : null}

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