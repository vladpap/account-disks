import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { HStack, Layout, LayoutContent, LayoutHeader, VStack } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Table } from '@astryxdesign/core/Table';
import type { TableColumn } from '@astryxdesign/core/Table';
import { Heading, Text } from '@astryxdesign/core/Text';
import type { ApiClient } from '../../api/api-client.js';
import type {
  SystemStatusBackupMark,
  SystemStatusNotification,
} from '../../api/types.js';
import { useScreenData } from '../../screens/screen-data.js';
import { SkeletonRows } from '../../screens/screen-data-views.js';
import { backupMarkView } from './backup-display.js';
import {
  notificationCardLabel,
  notificationStatusPresentation,
  outboxEventLabel,
} from './notification-display.js';
import { loadSystemStatusScreenData } from './system-status-data.js';
import { SYSTEM_STATUS_FAILURE_COPY } from './system-status-errors.js';

/**
 * The system-status screen (tickets #57 and #68, spec #20, stories
 * 20–21): the administrator reads the health slice of the system —
 * the date of the last successful backup and every outbox row with
 * its delivery status (pending / sent / failed), attempt count, event,
 * and the card it belongs to.
 *
 * The «backup от <дата>» block (ticket #68) sits above the table as
 * its own section: the mark comes from GET
 * /api/system-status/backup, and a system without a readable mark
 * shows the honest «бэкапов не было» line — a normal state, never an
 * error banner (the ticket pins this).
 *
 * The notification rows are a dense Table (the Astryx rule for dense
 * data): failed rows answer first — the server orders them that way
 * (story 21), so delivery problems are visible immediately without
 * sorting. The card column links to the card screen at
 * /admin/receipts/:receiptId, which ticket #50 registers.
 *
 * The screen is read-only: there is no retry or resend affordance —
 * delivery of undelivered notifications is the sender's merit (issue
 * #18, out of this ticket's scope), and the backup block is a mark
 * read only (the backup job of spec #21 owns the write).
 *
 * The content stacks its sections in one VStack: the backup block
 * above, the notifications table below.
 */

/** Number of skeleton rows shown while the status loads. */
const SKELETON_ROW_COUNT = 5;

/** Props of the system-status screen. */
export interface SystemStatusScreenProps {
  /**
   * The session API client (initData header attached); created once by
   * the auth gate and threaded through the admin section frame.
   */
  apiClient: ApiClient;
}

/**
 * Renders the system-status screen: the header, the loading skeleton,
 * the failure banner, the «backup от <дата>» block, and the
 * notification table (or its empty state).
 *
 * @param props The session API client.
 * @returns The framed screen.
 */
export function SystemStatusScreen({ apiClient }: SystemStatusScreenProps) {
  const navigate = useNavigate();
  const loadScreenData = useCallback(() => loadSystemStatusScreenData(apiClient), [apiClient]);
  const { state, retry } = useScreenData(loadScreenData);

  /**
   * The content area for the current state: skeleton rows while
   * loading, the failure banner on failure, and the backup block plus
   * the notifications table when ready (the sibling screens' pattern).
   */
  function renderContentArea() {
    if (state.kind === 'loading') {
      return <SkeletonRows rowCount={SKELETON_ROW_COUNT} />;
    }

    if (state.kind === 'failed') {
      // The loader maps every failure into its payload, so this branch
      // guards a future loader change that rejects again.
      return (
        <FailureBanner
          message={SYSTEM_STATUS_FAILURE_COPY.genericFailureMessage}
          onRetry={retry}
        />
      );
    }

    if (state.data.kind === 'failed') {
      return <FailureBanner message={state.data.message} onRetry={retry} />;
    }

    return (
      <>
        {/* The «backup от <дата>» block above the table (ticket #68);
            the fragment keeps both sections as siblings of the VStack
            below, so the section gap applies between them. */}
        <BackupMarkBlock backupMark={state.data.backupMark} />
        <NotificationTable
          notifications={state.data.notifications}
          onOpenCard={(receiptId) => navigate(`/admin/receipts/${receiptId}`)}
        />
      </>
    );
  }

  return (
    <Layout
      height="fill"
      header={
        <LayoutHeader hasDivider>
          <VStack gap={1}>
            <Heading level={1}>Системный статус</Heading>
            <Text color="secondary">Уведомления в чат: pending / sent / failed</Text>
          </VStack>
        </LayoutHeader>
      }
      content={
        <LayoutContent role="main">
          {/* One stack of sections: the «backup от <дата>» block above
              the notifications table (ticket #68). */}
          <VStack gap={4}>
            {renderContentArea()}
          </VStack>
        </LayoutContent>
      }
    />
  );
}

/** Props of the notification table. */
interface NotificationTableProps {
  /** The outbox rows, failed first (the server's order). */
  notifications: SystemStatusNotification[];
  /** Opens the card screen for the row's receipt. */
  onOpenCard: (receiptId: number) => void;
}

/**
 * Renders the outbox rows as a dense table: delivery status (StatusDot
 * plus its domain-term label), attempt count, event (the GLOSSARY
 * term), and the card reference linking to the card screen.
 *
 * @param props The rows and the card opener.
 * @returns The table, or its empty state when no notification exists.
 */
function NotificationTable({ notifications, onOpenCard }: NotificationTableProps) {
  const columns: TableColumn<SystemStatusNotification>[] = [
    {
      key: 'status',
      header: 'Статус',
      renderCell: (notification) => {
        const presentation = notificationStatusPresentation(notification.status);
        return (
          <HStack gap={2} vAlign="center">
            <StatusDot variant={presentation.variant} label={presentation.label} />
            <Text type="body">{presentation.label}</Text>
          </HStack>
        );
      },
    },
    { key: 'attempts', header: 'Попытки' },
    {
      key: 'event',
      header: 'Событие',
      renderCell: (notification) => outboxEventLabel(notification.event),
    },
    {
      key: 'card',
      header: 'Карточка',
      renderCell: (notification) => (
        <Link onClick={() => onOpenCard(notification.receiptId)}>
          {notificationCardLabel(notification)}
        </Link>
      ),
    },
  ];

  return (
    <Table
      data={notifications}
      columns={columns}
      idKey="id"
      emptyState={<EmptyState title="Уведомлений пока нет" isCompact />}
    />
  );
}

/** Props of the «backup от <дата>» block. */
interface BackupMarkBlockProps {
  /** The backup mark of GET /api/system-status/backup (ticket #68). */
  backupMark: SystemStatusBackupMark;
}

/**
 * Renders the «backup от <дата>» block (ticket #68, story 20): the
 * date of the last successful backup, or the honest «бэкапов не было»
 * line when the system has no readable mark — a normal state, never
 * an error banner (the ticket pins this). The mapping and the
 * Europe/Moscow date convention live in backup-display.ts.
 *
 * @param props The backup mark from the loader payload.
 * @returns The padded stack with the Russian line.
 */
function BackupMarkBlock({ backupMark }: BackupMarkBlockProps) {
  const view = backupMarkView(backupMark.lastBackupAt);
  return (
    <VStack gap={1} padding={3}>
      <Text type="body">{view.displayText}</Text>
    </VStack>
  );
}

/** Props of the load-failure banner. */
interface FailureBannerProps {
  /** The human Russian copy of the failure (system-status-errors.ts). */
  message: string;
  /** Re-runs the load: the retry action of the banner. */
  onRetry: () => void;
}

/**
 * Renders the load-failure banner: the screen's error state with the
 * mapped failure copy and a retry (the shape of the shared
 * DataLoadError, with the description carrying the mapped message).
 *
 * @param props The failure copy and the retry action.
 * @returns The padded stack with the error banner.
 */
function FailureBanner({ message, onRetry }: FailureBannerProps) {
  return (
    <VStack gap={3} padding={3}>
      <Banner
        status="error"
        title="Не удалось загрузить данные"
        description={message}
        endContent={
          <Button label="Повторить" variant="secondary" onClick={onRetry} />
        }
      />
    </VStack>
  );
}