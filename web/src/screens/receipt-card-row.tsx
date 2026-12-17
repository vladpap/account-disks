import { VStack } from '@astryxdesign/core/Layout';
import { ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import type { ApiClient } from '../api/api-client.js';
import type { ReceiptListItem } from '../api/types.js';
import { buildReceiptCardView } from '../format/receipt-card.js';
import { PhotoThumbnail } from './photo-thumbnail.js';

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
 * Ticket #44 hook: the «Отдать» button belongs here. For a card that
 * is «в наличии» (isReceiptInStock in project-segments.ts), render a
 * Button with label «Отдать» in the ListItem's endContent slot; its
 * onClick opens the handover bottom sheet that posts
 * POST /api/receipts/:id/handover (see api-surface §1). The row has
 * no onClick of its own, so the nested button will not fight a row
 * action; the endContent slot is the single place #44 needs to touch.
 */

/** Props of the receipt card row. */
export interface ReceiptCardRowProps {
  /** The session API client; fetches the card photo bytes with the header. */
  apiClient: ApiClient;
  /** The card row from GET /api/receipts?projectId=… (incl. authorName, #71). */
  receipt: ReceiptListItem;
  /** The media type name joined from GET /api/media-types. */
  mediaTypeName: string;
}

/**
 * Renders one card of the project: photo, title, meta line, and the
 * note lines.
 *
 * @param props The session client, the card, and its media type name.
 * @returns The List row for the project screen's card list.
 */
export function ReceiptCardRow({ apiClient, receipt, mediaTypeName }: ReceiptCardRowProps) {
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
      // Ticket #44 hook: for in-stock cards, the «Отдать» Button goes
      // here (endContent); see the module docstring.
    />
  );
}