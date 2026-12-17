import { useCallback, useState } from 'react';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Heading, Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import type { ApiClient } from '../api/api-client.js';
import type { ReceiptListItem } from '../api/types.js';
import { dataRefreshBus } from '../data/refresh-bus.js';
import { buildReceiptCardView } from '../format/receipt-card.js';
import { PhotoThumbnail } from '../screens/photo-thumbnail.js';
import { handoverBodySchema } from './handover-schema.js';
import { mapHandoverFailureToMessage, messageForHandoverValidationDetail } from './handover-errors.js';

/**
 * The handover bottom sheet (issue #44, spec #19 stories 21–23).
 *
 * «Отдача» opens from a «в наличии» card's «Отдать» button on the
 * project screen and settles OVER the current screen as a bottom sheet —
 * never as a separate page (spec #19 variant B). The sheet carries the
 * brief read-only card being handed over (prototype structure: photo +
 * title + meta), the заметка отдачи field, and the on-the-spot hint that
 * a partial handover is described in the note (story 22): partial
 * handovers are NOT split into separate records and the quantity never
 * changes (решение #7).
 *
 * Date decision (story 23, documented per the ticket): the handover date
 * is set automatically and is NOT editable — the server stamps
 * todayInMoscow() at submission (server/src/routes/receipts.ts). The
 * sheet therefore renders NO date input and NO concrete date value: a
 * date shown while the sheet is open could drift from the stamped one
 * across the Moscow midnight boundary, and an editable date would break
 * the registry-date trustworthiness the story protects. The sheet says
 * the date is automatic instead, mirroring the intake sheet's «Дата и
 * автор проставляются автоматически.» line.
 *
 * Button availability: own-media cards and cards without an intake date
 * cannot be handed over (server 409 handover_not_allowed), and the row
 * never offers the button for them (isReceiptInStock is exactly the
 * server's allow condition). A 409 can still arrive from a stale list;
 * mapHandoverFailureToMessage turns it into human Russian text.
 *
 * Submission posts POST /api/receipts/:id/handover as JSON with the
 * body validated by the client zod mirror (handover-schema.ts — UX
 * duplication only, the server stays the source of truth). Rejected
 * actions surface through mapHandoverFailureToMessage (story 25) — never
 * the server's English text, never a promise of chat delivery (the
 * outbox is async, решение #18). On success: the «Запись сохранена»
 * toast, an immediate dataRefreshBus emit so the summary and lists
 * refetch (решение #5 — the card then moves to the «Отдан заказчику»
 * segment, whose logic already derives it from handoverDate), and the
 * sheet closes.
 *
 * Sheet setup: purpose="form" + height="tall" + padding={4}, the same
 * documented setup as the intake (#45) and own-media (#46) sheets — the
 * form contains a text-entry control (Заметка отдачи), and 'tall' is
 * the only height with mobile-keyboard accommodation; purpose="form"
 * protects the entered note: Escape only, scrim clicks and swipes
 * blocked.
 */

/** The card being handed over, captured when «Отдать» is clicked. */
export interface HandoverTarget {
  /** The card row from GET /api/receipts (incl. authorName, #71). */
  readonly receipt: ReceiptListItem;
  /** The media type name joined from GET /api/media-types. */
  readonly mediaTypeName: string;
  /** The open project's name, shown so the sheet is self-contained. */
  readonly projectName: string;
}

/** Props of the handover sheet. */
export interface HandoverSheetProps {
  /** The session API client; every request carries the initData header. */
  apiClient: ApiClient;
  /** Whether the sheet is open (controlled by the project screen). */
  isOpen: boolean;
  /** Reports open-state changes (Escape, or the close after a save). */
  onOpenChange: (isOpen: boolean) => void;
  /** The card being handed over, or null when no handover is open. */
  target: HandoverTarget | null;
}

/** Props of the handover form inside the sheet. */
interface HandoverFormProps {
  apiClient: ApiClient;
  target: HandoverTarget;
  /** Called after a successful save; closes the sheet. */
  onSaved: () => void;
}

/** The confirmation toast body (story 27): the save only, never chat. */
const SAVED_TOAST_BODY = 'Запись сохранена';

/**
 * The handover bottom sheet: purpose="form", height="tall", over the
 * current screen.
 *
 * The sheet keeps its children mounted while closed, so every opening
 * must start from a fresh draft: the form remounts with a new key the
 * moment the sheet opens (a render-phase state adjustment, so the fresh
 * form is what the opening animation shows).
 *
 * @param props The API client, open state, and the card being handed over.
 * @returns The controlled handover sheet.
 */
export function HandoverSheet({ apiClient, isOpen, onOpenChange, target }: HandoverSheetProps) {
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
    <BottomSheet isOpen={isOpen} onOpenChange={onOpenChange} label="Отдача" purpose="form" height="tall" padding={4}>
      {isOpen && target !== null ? (
        <HandoverForm
          key={formKey}
          apiClient={apiClient}
          target={target}
          onSaved={() => onOpenChange(false)}
        />
      ) : null}
    </BottomSheet>
  );
}

/**
 * The handover form: the brief read-only card, the заметка отдачи field
 * with the partial-handover hint, and the JSON submission.
 *
 * @param props The API client, the card being handed over, the save callback.
 * @returns The card summary, the note field, and the submit button.
 */
function HandoverForm({ apiClient, target, onSaved }: HandoverFormProps) {
  const showToast = useToast();

  const [handoverNote, setHandoverNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // The brief read-only card reuses the project row's view builder, so
  // the sheet and the list never phrase the same card differently.
  const cardView = buildReceiptCardView(target.receipt, target.mediaTypeName);

  /**
   * Validates the draft against the client mirror of the server body
   * schema, posts the JSON handover, and on success confirms the save,
   * signals the refresh bus, and closes the sheet. Failures land in the
   * form error banner as human Russian text.
   */
  const handleSubmit = useCallback(async (): Promise<void> => {
    setFormError(null);

    const parseResult = handoverBodySchema.safeParse({ handoverNote });
    if (!parseResult.success) {
      // The mirror has exactly one field rule; its wording is shared
      // with the server-detail mapping so both paths say the same thing.
      setFormError(messageForHandoverValidationDetail('handoverNote'));
      return;
    }

    setIsSubmitting(true);
    try {
      await apiClient.request<unknown>(`/api/receipts/${target.receipt.id}/handover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parseResult.data),
      });
      // Decision #5: confirm the save (never chat delivery) and refresh
      // the summary and lists immediately through the bus the screens
      // subscribe to.
      showToast({ body: SAVED_TOAST_BODY, type: 'info' });
      dataRefreshBus.emit();
      onSaved();
    } catch (error) {
      setFormError(mapHandoverFailureToMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  }, [apiClient, handoverNote, onSaved, showToast, target.receipt.id]);

  return (
    <VStack gap={3}>
      <Heading level={2}>Отдача</Heading>

      {/* The brief read-only card: the receipt being handed over, so the
          participant confirms WHAT is going out before the mark. */}
      <HStack gap={3} vAlign="center">
        <PhotoThumbnail
          apiClient={apiClient}
          photoPath={target.receipt.photoPath}
          alt="Фото поступления"
        />
        <VStack gap={1}>
          <Text>{cardView.titleLine}</Text>
          <Text type="supporting">{cardView.metaLine}</Text>
          <Text type="supporting">Проект: {target.projectName}</Text>
        </VStack>
      </HStack>

      {formError !== null ? <Banner status="error" title={formError} /> : null}

      <TextArea
        label="Заметка отдачи"
        isOptional
        rows={2}
        value={handoverNote}
        onChange={setHandoverNote}
        width="100%"
        isDisabled={isSubmitting}
      />
      {/* Story 22: the partial-handover hint lives where the note is
          written — a partial handover is described here, never split
          into separate records (решение #7). */}
      <Text type="supporting">
        Если отдача частичная, опишите её в заметке отдачи — количество носителей не меняется.
      </Text>
      {/* Story 23: the date is automatic and non-editable (see the module
          docstring for the decision to show no concrete date value). */}
      <Text type="supporting">Дата отдачи проставляется автоматически и не редактируется.</Text>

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