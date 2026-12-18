import { Button } from '@astryxdesign/core/Button';
import { VStack } from '@astryxdesign/core/Layout';
import { ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import type { ApiClient } from '../api/api-client.js';
import type { ReceiptListItem } from '../api/types.js';
import { buildReceiptCardView } from '../format/receipt-card.js';
import { PhotoThumbnail } from './photo-thumbnail.js';
import { isReceiptInStock } from './project-segments.js';

/**
 * One receipt card row of the project screen (ticket #43, story 12).
 *
 * Dense data is rows, not Card-wrapped lists (Astryx rule): the card
 * is a List row with the photo as start content, the именование (or
 * «тип · количество шт.») as the label, and the meta line plus the
 * note lines as a wrapping description node — every business date
 * inside it has already passed through formatBusinessDate (the pure
 * function shared with the main screen). The photo follows the
 * project-thumbnail pattern: bytes fetched through the API client
 * (an <img src> cannot send the initData header) and rendered from a
 * revoked-on-unmount object URL.
 *
 * Ticket #44 hook (implemented): for a card that is «в наличии»
 * (isReceiptInStock in project-segments.ts — the server's own allow
 * condition for the handover), a «Отдать» Button renders in the
 * ListItem's endContent slot; its onClick opens the handover bottom
 * sheet (web/src/handover/handover-sheet.tsx) that posts
 * POST /api/receipts/:id/handover. Cards the server rejects with 409
 * handover_not_allowed (own media, no intake date) never see the
 * button; a 409 from a stale list still maps to human text in the
 * sheet. The row has no onClick of its own, so the nested button will
 * not fight a row action; endContent is the single place the ticket
 * touches.
 */

/** Props of the receipt card row. */
export interface ReceiptCardRowProps {
  /** The session API client; fetches the card photo bytes with the header. */
  apiClient: ApiClient;
  /** The card row from GET /api/receipts?projectId=… (incl. authorName, #71). */
  receipt: ReceiptListItem;
  /** The media type name joined from GET /api/media-types. */
  mediaTypeName: string;
  /**
   * Opens the handover bottom sheet for this card (ticket #44). Only
   * reachable through the «Отдать» button, which the row renders for
   * «в наличии» cards alone.
   */
  onHandover: () => void;
}

/**
 * Renders one card of the project: photo, title, meta line, the note
 * lines, and — for «в наличии» cards — the «Отдать» action button.
 *
 * @param props The session client, the card, its media type name, and
 *   the handover-sheet opener.
 * @returns The List row for the project screen's card list.
 */
export function ReceiptCardRow({ apiClient, receipt, mediaTypeName, onHandover }: ReceiptCardRowProps) {
  const cardView = buildReceiptCardView(receipt, mediaTypeName);

  return (
    <ListItem
      itemKey={receipt.id}
      align="start"
      label={cardView.titleLine}
      startContent={
        <PhotoThumbnail
          apiClient={apiClient}
          photoPath={receipt.photoPath}
          alt={receipt.kind === 'own_media' ? 'Фото своих носителей' : 'Фото поступления'}
        />
      }
      description={
        <VStack gap={1}>
          <Text type="supporting">{cardView.metaLine}</Text>
          {cardView.intakeNoteLine !== null ? (
            <Text type="supporting">{cardView.intakeNoteLine}</Text>
          ) : null}
          {cardView.handoverNoteLine !== null ? (
            <Text type="supporting">{cardView.handoverNoteLine}</Text>
          ) : null}
        </VStack>
      }
      // Ticket #44: the «Отдать» action belongs to «в наличии» cards
      // only — the server rejects the handover of every other card
      // (409 handover_not_allowed), so the button never appears for
      // them (see the module docstring).
      endContent={
        isReceiptInStock(receipt) ? (
          <Button label="Отдать" variant="secondary" size="sm" onClick={onHandover} />
        ) : null
      }
    />
  );
}