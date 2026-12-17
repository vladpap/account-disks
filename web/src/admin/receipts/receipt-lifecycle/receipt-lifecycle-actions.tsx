import { useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { useToast } from '@astryxdesign/core/Toast';
import type { ApiClient } from '../../../api/api-client.js';
import type { ReceiptCardDetail } from '../../../api/types.js';
import { dataRefreshBus } from '../../../data/refresh-bus.js';
import { resolveReceiptLifecycleAction } from './receipt-lifecycle-action.js';
import { mapReceiptLifecycleFailureToMessage } from './receipt-lifecycle-errors.js';

/**
 * The card screen's lifecycle actions (issue #52, spec #20): «Удалить»
 * for a live card and «Восстановить» for a deleted one — the wave-4
 * action pair that attaches to the card screen's header action slot
 * (receipt-card-screen.tsx), stories 7–9.
 *
 * The component is self-contained so parallel tickets (#51 edit form,
 * #56 photo replace) attach their own modules beside it without
 * touching the screen — it takes the loaded card (the same shape the
 * sibling action components take), decides which action renders
 * (resolveReceiptLifecycleAction), and owns the request, the
 * confirmation, the feedback, and the refresh. The confirmation
 * dialogs name the card through confirmationSubjectOf: the именование
 * when the card has one, otherwise its number — the component holds
 * the card alone, so the screen's type-based title fallback (the
 * справочник join) is not available inside it.
 *
 * Delete (story 7 — possible but not accidental): the «Удалить» button
 * opens an AlertDialog confirmation naming the card and the consequence;
 * only the confirmed DELETE /api/receipts/:id soft-deletes the card.
 * The dialog holds open with isActionLoading while the request runs and
 * refuses to close mid-flight (the administrators screen's contract,
 * ticket #55).
 *
 * Restore (story 8): the «Восстановить» button confirms through its own
 * AlertDialog, then POST /api/receipts/:id/restore brings the card back
 * to the registry.
 *
 * Journal (story 9): both actions write their «удалено» /
 * «восстановлено» entries server-side with author and time — nothing is
 * built here; after the refresh bus refetches, the card's history
 * section (ChangeLogEntryRow) shows the entries.
 *
 * Feedback: a success toast plus dataRefreshBus.emit() (решение #5) so
 * the card screen refetches — the «Удалён» marker and the action set
 * flip from the new deletedAt — and the registry refetches with the
 * deleted marker. Failures surface as human Russian text through the
 * lifecycle failure copy (receipt-lifecycle-errors.ts): the 409 guards
 * (already_deleted, card_not_deleted), the 404 receipt_not_found, and
 * the shared auth/outage/network cascades.
 *
 * Terminology follows GLOSSARY.md: «удалена» / «восстановлена» per the
 * journal's action labels — never «лог», never «аудит», never
 * hard-delete wording.
 */

/** Toast copy of a successful soft delete. */
const DELETED_TOAST_BODY = 'Карточка удалена';

/** Toast copy of a successful restore. */
const RESTORED_TOAST_BODY = 'Карточка восстановлена';

/** Props of the card screen's lifecycle actions. */
export interface ReceiptLifecycleActionsProps {
  /** The session API client (initData header attached); created once by the auth gate. */
  apiClient: ApiClient;
  /**
   * The loaded card (GET /api/receipts/:id detail answer) — the same
   * shape the sibling action components take; its id and delete stamp
   * drive the actions.
   */
  card: ReceiptCardDetail;
}

/**
 * Builds the subject the confirmation dialogs name the card with: the
 * именование when the card has one («Карточка «именование»»), otherwise
 * its number («Карточка №5» — the identifier style the outbox captions
 * use). The component holds the card alone — the справочник join the
 * screen's title line falls back on («<тип> · <количество> шт.») is not
 * available inside it — and the number always identifies the card
 * unambiguously.
 *
 * @param card The loaded card.
 * @returns The subject phrase both dialog descriptions start with.
 */
function confirmationSubjectOf(card: ReceiptCardDetail): string {
  return card.naming !== null ? `Карточка «${card.naming}»` : `Карточка №${card.id}`;
}

/**
 * Renders the lifecycle action pair for one card.
 *
 * @param props The session client and the loaded card.
 * @returns The trigger button (delete for a live card, restore for a
 *   deleted one) and its confirmation dialogs.
 */
export function ReceiptLifecycleActions({ apiClient, card }: ReceiptLifecycleActionsProps) {
  const showToast = useToast();

  // The resolved action: 'delete' for a live card, 'restore' for a
  // deleted one (receipt-lifecycle-action.ts) — the card's delete
  // stamp decides.
  const lifecycleAction = resolveReceiptLifecycleAction(card.deletedAt);
  const cardSubject = confirmationSubjectOf(card);

  // Which confirmation dialog is open, the request in flight, and the
  // shared busy guard (both dialogs and the trigger button honour it).
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isRestoreDialogOpen, setIsRestoreDialogOpen] = useState(false);
  const [isBusy, setIsBusy] = useState(false);

  /**
   * Soft-deletes the card through DELETE /api/receipts/:id. The dialog
   * closes on settle in both outcomes (the component's contract); a
   * success toasts and emits the refresh bus so the card screen (the
   * «Удалён» marker, the restore action) and the registry refetch, and
   * a failure surfaces as human Russian text through the lifecycle
   * failure copy.
   */
  async function handleConfirmDelete(): Promise<void> {
    setIsBusy(true);
    try {
      await apiClient.request<ReceiptCardDetail>(`/api/receipts/${card.id}`, {
        method: 'DELETE',
      });
      setIsDeleteDialogOpen(false);
      showToast({ body: DELETED_TOAST_BODY, type: 'info' });
      dataRefreshBus.emit();
    } catch (error) {
      setIsDeleteDialogOpen(false);
      showToast({ body: mapReceiptLifecycleFailureToMessage(error), type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  /**
   * Restores the card through POST /api/receipts/:id/restore. Same
   * settle contract as the delete: a success toasts and emits the bus
   * (the card returns to the registry, the «Удалён» marker disappears),
   * a failure surfaces as human Russian text.
   */
  async function handleConfirmRestore(): Promise<void> {
    setIsBusy(true);
    try {
      await apiClient.request<ReceiptCardDetail>(`/api/receipts/${card.id}/restore`, {
        method: 'POST',
      });
      setIsRestoreDialogOpen(false);
      showToast({ body: RESTORED_TOAST_BODY, type: 'info' });
      dataRefreshBus.emit();
    } catch (error) {
      setIsRestoreDialogOpen(false);
      showToast({ body: mapReceiptLifecycleFailureToMessage(error), type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  if (lifecycleAction === 'delete') {
    return (
      <>
        <Button
          label="Удалить"
          variant="ghost"
          size="sm"
          isDisabled={isBusy}
          onClick={() => setIsDeleteDialogOpen(true)}
        />
        {/* The delete confirmation: destructive by default, naming the
            card and the consequence (soft delete, recoverable,
            journaled); it holds open with isActionLoading while the
            request runs and refuses to close mid-flight. */}
        <AlertDialog
          isOpen={isDeleteDialogOpen}
          onOpenChange={(isOpen) => {
            if (!isOpen && !isBusy) {
              setIsDeleteDialogOpen(false);
            }
          }}
          title="Удалить карточку?"
          description={
            `${cardSubject} будет удалена. ` +
            'Данные карточки сохраняются — её можно восстановить позже, ' +
            'а запись об удалении попадёт в журнал изменений.'
          }
          actionLabel="Удалить"
          onAction={handleConfirmDelete}
          cancelLabel="Отмена"
          isActionLoading={isBusy}
        />
      </>
    );
  }

  return (
    <>
      <Button
        label="Восстановить"
        variant="ghost"
        size="sm"
        isDisabled={isBusy}
        onClick={() => setIsRestoreDialogOpen(true)}
      />
      {/* The restore confirmation: not destructive (the action variant
          says so), naming the card and the consequence (back to the
          registry, journaled). */}
      <AlertDialog
        isOpen={isRestoreDialogOpen}
        onOpenChange={(isOpen) => {
          if (!isOpen && !isBusy) {
            setIsRestoreDialogOpen(false);
          }
        }}
        title="Восстановить карточку?"
        description={
          `${cardSubject} вернётся в реестр. ` +
          'Запись о восстановлении попадёт в журнал изменений.'
        }
        actionLabel="Восстановить"
        actionVariant="primary"
        onAction={handleConfirmRestore}
        cancelLabel="Отмена"
        isActionLoading={isBusy}
      />
    </>
  );
}