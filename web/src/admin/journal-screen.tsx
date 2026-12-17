import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutHeader,
  StackItem,
  VStack,
} from '@astryxdesign/core/Layout';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { List } from '@astryxdesign/core/List';
import { Heading, Text } from '@astryxdesign/core/Text';
import type { ApiClient } from '../api/api-client.js';
import {
  fetchJournalScreenData,
  type JournalScreenData,
} from '../api/journal-screen-data.js';
import { screenFrameStyles } from '../screens/frame-styles.js';
import { useScreenData } from '../screens/screen-data.js';
import { DataLoadError, SkeletonRows } from '../screens/screen-data-views.js';
import { ADMIN_SECTION_ROOT_PATH } from './admin-nav.js';
import { ChangeLogEntryRow } from './journal-entry.js';

/**
 * The global change journal screen (issue #53, spec #20, glossary:
 * «журнал изменений»).
 *
 * One row per entry of GET /api/change-log — every action across every
 * card, newest first: the time (Europe/Moscow), the author, the action,
 * and for edits the «было → стало» values with the справочник names
 * joined in. The rows render through the reusable ChangeLogEntryRow
 * (journal-entry.tsx), the same renderer the card screen's history
 * (ticket #50) uses over the same entry shape.
 *
 * The screen is read-only (решение #3: the journal is the
 * administrator's control view, never an action surface): no edit
 * affordances anywhere. The role is enforced by the API — the endpoint
 * is administrator-only and answers participants with 403 — and by the
 * admin section frame one level up; this screen is the interface, not
 * the guard.
 *
 * Each row links back to its card (/admin/receipts/:receiptId). That
 * detail route is registered by ticket #50 (a later wave); until it
 * lands, the admin section's catch-all returns the navigation to the
 * section landing — the expected intermediate state of this ticket.
 *
 * The states follow the screens' shared lifecycle (screen-data.ts):
 * skeleton rows while loading, the error banner with a retry on
 * failure, an EmptyState while the journal is empty, and the refresh
 * bus refetches the journal after every save elsewhere (решение #5).
 */

/** Number of skeleton rows shown while the journal loads. */
const SKELETON_ROW_COUNT = 6;

/** Props of the journal screen. */
export interface JournalScreenProps {
  /**
   * The session API client (initData header attached); created once by
   * the auth gate and passed through the admin section frame.
   */
  apiClient: ApiClient;
}

/**
 * Renders the global change journal.
 *
 * @param props The session API client.
 * @returns The framed journal screen.
 */
export function JournalScreen({ apiClient }: JournalScreenProps) {
  const navigate = useNavigate();

  const loadScreenData = useCallback(
    () => fetchJournalScreenData(apiClient),
    [apiClient],
  );
  const { state: screenState, retry } = useScreenData<JournalScreenData>(loadScreenData);

  /**
   * The rows area content for the current state: skeleton rows while
   * loading, the error banner on failure, the empty state or the entry
   * rows when ready.
   */
  function renderRowsArea() {
    if (screenState.kind === 'loading') {
      return <SkeletonRows rowCount={SKELETON_ROW_COUNT} />;
    }

    if (screenState.kind === 'failed') {
      return <DataLoadError onRetry={retry} />;
    }

    const journalData = screenState.data;
    if (journalData.entries.length === 0) {
      return (
        <EmptyState
          title="Журнал изменений пуст"
          description="Здесь появятся все действия по карточкам: создание, отдача, исправления, удаление и восстановление."
        />
      );
    }

    return (
      <List hasDividers>
        {journalData.entries.map((entry) => (
          <ChangeLogEntryRow
            key={entry.id}
            entry={entry}
            referenceNames={journalData.referenceNames}
            // The card detail route (/admin/receipts/:receiptId) is
            // registered by ticket #50; until it lands the admin
            // section catch-all returns this navigation to the landing.
            onOpenReceipt={(receiptId) => navigate(`/admin/receipts/${receiptId}`)}
          />
        ))}
      </List>
    );
  }

  return (
    <Layout
      height="fill"
      header={
        <LayoutHeader hasDivider>
          <HStack gap={3} vAlign="center" wrap="wrap">
            <StackItem size="fill">
              <HStack gap={2} vAlign="center">
                <Button
                  label="Назад"
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon="chevronLeft" size="sm" />}
                  onClick={() => navigate(ADMIN_SECTION_ROOT_PATH)}
                />
                <VStack gap={0}>
                  <Heading level={1}>Журнал изменений</Heading>
                  <Text color="secondary">История действий по всем карточкам</Text>
                </VStack>
              </HStack>
            </StackItem>
          </HStack>
        </LayoutHeader>
      }
      content={
        <LayoutContent role="main" padding={0}>
          <VStack gap={0} style={screenFrameStyles.contentFill}>
            <StackItem size="fill" style={screenFrameStyles.rows}>
              {renderRowsArea()}
            </StackItem>
          </VStack>
        </LayoutContent>
      }
    />
  );
}