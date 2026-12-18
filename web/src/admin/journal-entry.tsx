import { VStack } from '@astryxdesign/core/Layout';
import { Icon } from '@astryxdesign/core/Icon';
import { ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import type { ChangeLogEntry } from '../api/types.js';
import { buildChangeLogEntryView, type ChangeLogReferenceNames } from './journal-format.js';

/**
 * The reusable journal entry row (issue #53, spec #20, glossary:
 * «журнал изменений»): one change-log entry as a List row — the action
 * line, the author and time meta line, and the «было → стало» line of
 * an edit.
 *
 * Both journal sources render the same entry shape: the global journal
 * (GET /api/change-log, this screen) and the card screen's history
 * (GET /api/receipts/:id/log, ticket #50). This component is the shared
 * renderer both screens import; every display decision lives in the
 * pure, unit-tested journal-format.ts seam, so the wording never forks
 * between the two sources.
 *
 * Read-only by construction: the row carries no edit affordances (the
 * journal is «только чтение», ticket #53). The row links back to its
 * card through onOpenReceipt when the caller supplies one — the global
 * journal passes the navigation to /admin/receipts/:receiptId; inside
 * the card screen's own history the callback is omitted (the row is
 * already on its card) and the row renders as a plain List row without
 * the navigation chevron.
 */

/** Props of the journal entry row. */
export interface ChangeLogEntryRowProps {
  /** The entry from either journal source (the shapes are identical). */
  entry: ChangeLogEntry;
  /** The справочник id→name maps the «было → стало» line joins with. */
  referenceNames: ChangeLogReferenceNames;
  /**
   * Opens the entry's card (the global journal navigates to its detail
   * route). Omitted inside the card screen's own history, which also
   * drops the navigation chevron.
   */
  onOpenReceipt?: (receiptId: number) => void;
}

/**
 * Renders one journal entry row.
 *
 * @param props The entry, the справочник joins, and the optional card
 *   opener.
 * @returns The List row for the journal or the card-history list.
 */
export function ChangeLogEntryRow({
  entry,
  referenceNames,
  onOpenReceipt,
}: ChangeLogEntryRowProps) {
  const entryView = buildChangeLogEntryView(entry, referenceNames);

  return (
    <ListItem
      itemKey={entry.id}
      label={entryView.actionLine}
      description={
        <VStack gap={1}>
          <Text type="supporting">{entryView.metaLine}</Text>
          {entryView.changeLine !== null ? (
            <Text type="supporting">{entryView.changeLine}</Text>
          ) : null}
        </VStack>
      }
      onClick={
        onOpenReceipt === undefined ? undefined : () => onOpenReceipt(entry.receiptId)
      }
      endContent={
        onOpenReceipt === undefined ? undefined : (
          <Icon icon="chevronRight" size="sm" color="secondary" />
        )
      }
    />
  );
}