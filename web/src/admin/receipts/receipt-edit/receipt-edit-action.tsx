import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import type { ApiClient } from '../../../api/api-client.js';
import type { ReceiptCardDetail } from '../../../api/types.js';
import { ReceiptEditSheet } from './receipt-edit-sheet.js';

/**
 * The «Исправить» action of the admin card screen (issue #51, spec #20).
 *
 * A self-contained module (per the ticket's conflict-avoidance rule —
 * tickets #52 and #56 attach their own actions to the same header slot):
 * the card screen adds one import and one component line. The component
 * owns the correction sheet's open state and renders the button inline
 * in the header's action slot plus the controlled ReceiptEditSheet —
 * the sheet is a native dialog in the browser's top layer, so its place
 * in the header's layout stack does not matter.
 *
 * The action is offered for every card the screen shows, deleted cards
 * included: the server lets an administrator correct a soft-deleted
 * card (server/test/receipts-edit.test.ts — the unified administrator
 * rule in domain/receipts.ts), and the screen's «Удалён» marker next to
 * the title is the context. Hiding the action would withhold a
 * server-allowed capability without explanation.
 *
 * After a successful save the sheet runs the established save ritual
 * (confirmSuccessfulSave: the «Запись сохранена» toast, the
 * dataRefreshBus emit, the close); the screen wires onSaved to its own
 * refetch as well — the bus emit and the retry bump merge into one
 * refetch (React batches both state updates), so the updated card and
 * the updated journal show immediately.
 */

/** Props of the correction action. */
export interface ReceiptEditActionProps {
  /** The session API client (initData header attached). */
  apiClient: ApiClient;
  /** The card being corrected (GET /api/receipts/:id detail answer). */
  card: ReceiptCardDetail;
  /** Called after a successful save; the screen wires it to its refetch. */
  onSaved: () => void;
}

/**
 * Renders the «Исправить» button and the correction sheet it opens.
 *
 * @param props The API client, the card, and the save callback.
 * @returns The action button and the controlled correction sheet.
 */
export function ReceiptEditAction({ apiClient, card, onSaved }: ReceiptEditActionProps) {
  const [isCorrectionOpen, setIsCorrectionOpen] = useState(false);

  return (
    <>
      <Button
        label="Исправить"
        variant="secondary"
        size="sm"
        onClick={() => setIsCorrectionOpen(true)}
      />
      <ReceiptEditSheet
        apiClient={apiClient}
        card={card}
        isOpen={isCorrectionOpen}
        onOpenChange={setIsCorrectionOpen}
        onSaved={onSaved}
      />
    </>
  );
}