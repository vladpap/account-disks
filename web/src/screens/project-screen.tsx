import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutHeader,
  StackItem,
  VStack,
} from '@astryxdesign/core/Layout';
import { Heading } from '@astryxdesign/core/Text';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { List } from '@astryxdesign/core/List';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@astryxdesign/core/SegmentedControl';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import type { ApiClient } from '../api/api-client.js';
import {
  fetchProjectScreenData,
  parseProjectIdParam,
  type ProjectScreenData,
} from '../api/project-screen-data.js';
import { dataRefreshBus } from '../data/refresh-bus.js';
import { HandoverSheet, type HandoverTarget } from '../handover/handover-sheet.js';
import {
  filterReceiptsBySegment,
  type SegmentValue,
} from './project-segments.js';
import { ReceiptCardRow } from './receipt-card-row.js';
import { screenFrameStyles } from './frame-styles.js';

/**
 * Project screen of the participant mini app (issue #43, spec #19
 * stories 11 and 14, variant B «По проектам»).
 *
 * The frame is the ticket #40 scaffold this screen already carried
 * (back control and «Проект» title in the header, the segment control,
 * the rows area); this ticket fills it with the project's real cards:
 *
 * - GET /api/receipts?projectId=… loads the project's cards (no
 *   pagination exists), joined with GET /api/media-types for the type
 *   names and GET /api/projects for the project name (there is no
 *   single-project endpoint);
 * - the card rows show photo, type, quantity, intake date, author,
 *   именование, and the notes (story 12) — see receipt-card-row.tsx;
 * - the «В наличии / Отдан заказчику» segment works INSIDE the
 *   project (story 14) through filterReceiptsBySegment — the same
 *   derivations as the main screen's list (project-segments.ts);
 * - loading shows skeleton rows, an empty project or an empty segment
 *   an EmptyState, and a failed load an error Banner with a retry;
 * - after every action the data refresh bus refetches the screen
 *   (решение #5), so a handover made from a card (ticket #44) moves
 *   the card between segments immediately;
 * - ticket #44: a «в наличии» card carries the «Отдать» button (in the
 *   row's endContent — see receipt-card-row.tsx); it opens the handover
 *   bottom sheet over this screen with the card's summary, and the
 *   screen owns the sheet's overlay state (the selected card), beside
 *   the router like the panel sheets in action-overlays.tsx.
 *
 * A route parameter that is not a positive integer is a stale or hand-
 * made deep link: the screen redirects to the main screen instead of
 * fetching. A valid id whose project is missing from the project list
 * (the only not-found signal the API offers) renders the not-found
 * empty state.
 */

/** Segment values; the visible labels are GLOSSARY.md terms. */
const IN_STOCK_SEGMENT: SegmentValue = 'in-stock';
const HANDED_OVER_SEGMENT: SegmentValue = 'handed-over';

/** Number of skeleton rows shown while the data loads. */
const SKELETON_ROW_COUNT = 4;

/** The screen's data lifecycle: loading, ready with payloads, or failed. */
type ProjectScreenState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: ProjectScreenData }
  | { kind: 'failed' };

/** Props of the project screen. */
export interface ProjectScreenProps {
  /** The session API client (initData header attached); created once by the auth gate. */
  apiClient: ApiClient;
}

/**
 * The project screen for the route parameter of the current URL.
 *
 * @param props The session API client.
 * @returns The framed project screen fed by GET /api/receipts,
 *   GET /api/projects, and GET /api/media-types.
 */
export function ProjectScreen({ apiClient }: ProjectScreenProps) {
  const navigate = useNavigate();
  const { projectId: projectIdParam } = useParams<{ projectId: string }>();
  // A hand-made or stale deep link never fetches; the redirect below
  // runs before any request goes out.
  const projectId = parseProjectIdParam(projectIdParam);
  const [segment, setSegment] = useState<SegmentValue>(IN_STOCK_SEGMENT);
  const [screenState, setScreenState] = useState<ProjectScreenState>({ kind: 'loading' });
  // Bumping the attempt re-runs the load effect: the retry path of the
  // error banner and the refresh bus notifications.
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Ticket #44 overlay state: the card the «Отдать» button selected for
  // the handover sheet, or null when no handover is open. The sheet
  // lives beside the router here (like the panel sheets in
  // action-overlays.tsx) because the card data — the media type name and
  // the project name — belongs to this screen.
  const [handoverTarget, setHandoverTarget] = useState<HandoverTarget | null>(null);

  useEffect(() => {
    if (projectId === null) {
      return undefined; // The redirect branch below owns this render.
    }
    let isEffectCurrent = true;
    setScreenState({ kind: 'loading' });
    fetchProjectScreenData(apiClient, projectId)
      .then((data) => {
        if (isEffectCurrent) {
          setScreenState({ kind: 'ready', data });
        }
      })
      .catch(() => {
        // One error state for all three endpoints: the screen has no
        // meaningful partial data (the rows need the cards, the header
        // needs the project, the type names need the справочник).
        if (isEffectCurrent) {
          setScreenState({ kind: 'failed' });
        }
      });
    return () => {
      isEffectCurrent = false;
    };
  }, [apiClient, projectId, loadAttempt]);

  // Every save emits the refresh bus (решение #5); the screen refetches
  // on each notification. The unsubscribe runs on unmount, so a
  // remounted screen never double-fetches (refresh-bus.ts contract).
  useEffect(() => {
    const unsubscribeFromRefresh = dataRefreshBus.subscribe(() => {
      setLoadAttempt((attempt) => attempt + 1);
    });
    return unsubscribeFromRefresh;
  }, []);

  if (projectId === null) {
    return <Navigate to="/" replace />;
  }

  const visibleReceipts =
    screenState.kind === 'ready'
      ? filterReceiptsBySegment(screenState.data.receipts, segment)
      : [];

  /**
   * The media type name of a card, joined from the справочник. A
   * missing entry is unreachable while the data model holds (the write
   * paths validate mediaTypeId against the справочник), so the generic
   * glossary term «Носитель» stands in rather than crashing the row.
   */
  function mediaTypeNameOf(receipt: { mediaTypeId: number }): string {
    if (screenState.kind !== 'ready') {
      return 'Носитель'; // Unreachable in the ready branch; typed total anyway.
    }
    const mediaType = screenState.data.mediaTypes.find(
      (candidate) => candidate.id === receipt.mediaTypeId,
    );
    return mediaType?.name ?? 'Носитель';
  }

  /**
   * The empty-state copy for the ready state: a missing project, a
   * project without cards, and a segment without cards are three
   * different conditions, and each says why (EmptyState guidance: be
   * specific about what is empty and what comes next).
   */
  function emptyStateCopy(): { title: string; description: string } {
    if (screenState.kind !== 'ready') {
      // Unreachable in the ready branch; typed total anyway.
      return { title: '', description: '' };
    }
    if (screenState.data.project === null) {
      return {
        title: 'Проект не найден',
        description: 'Откройте проект из списка проектов.',
      };
    }
    if (screenState.data.receipts.length === 0) {
      return {
        title: 'В проекте пока нет карточек',
        description: 'Здесь появятся карточки поступлений и своих носителей проекта.',
      };
    }
    return {
      title: 'В этом сегменте карточек нет',
      description:
        segment === IN_STOCK_SEGMENT
          ? 'Сюда попадают карточки с датой поступления и без даты отдачи.'
          : 'Сюда попадают карточки с датой отдачи, включая свои носители.',
    };
  }

  /**
   * The rows area content for the current state: skeleton rows while
   * loading, the error banner on failure, the card list or an empty
   * state when ready.
   */
  function renderRowsArea() {
    if (screenState.kind === 'loading') {
      return (
        <VStack gap={4} style={screenFrameStyles.paddedRegion} aria-busy="true">
          {Array.from({ length: SKELETON_ROW_COUNT }, (_unusedEntry, rowIndex) => (
            <HStack key={rowIndex} gap={3} vAlign="center">
              <Skeleton
                width="var(--spacing-12)"
                height="var(--spacing-12)"
                radius={2}
                index={rowIndex}
              />
              <StackItem size="fill">
                <VStack gap={2}>
                  <Skeleton width="55%" height="var(--spacing-4)" radius={2} index={rowIndex} />
                  <Skeleton width="30%" height="var(--spacing-3)" radius={2} index={rowIndex} />
                </VStack>
              </StackItem>
            </HStack>
          ))}
        </VStack>
      );
    }

    if (screenState.kind === 'failed') {
      return (
        <VStack gap={3} style={screenFrameStyles.paddedRegion}>
          <Banner
            status="error"
            title="Не удалось загрузить данные"
            description="Проверьте соединение и повторите попытку."
            endContent={
              <Button
                label="Повторить"
                variant="secondary"
                onClick={() => setLoadAttempt((attempt) => attempt + 1)}
              />
            }
          />
        </VStack>
      );
    }

    if (visibleReceipts.length === 0) {
      const copy = emptyStateCopy();
      return <EmptyState title={copy.title} description={copy.description} />;
    }

    // Rows render only in the ready branch, so the project name is
    // available here; the fallback keeps the closure total anyway.
    const projectName =
      screenState.kind === 'ready' ? (screenState.data.project?.name ?? '') : '';

    return (
      <List hasDividers>
        {visibleReceipts.map((receipt) => (
          <ReceiptCardRow
            key={receipt.id}
            apiClient={apiClient}
            receipt={receipt}
            mediaTypeName={mediaTypeNameOf(receipt)}
            onHandover={() =>
              setHandoverTarget({
                receipt,
                mediaTypeName: mediaTypeNameOf(receipt),
                projectName,
              })
            }
          />
        ))}
      </List>
    );
  }

  return (
    <>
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
                    onClick={() => navigate('/')}
                  />
                  <Heading level={1}>
                    {screenState.kind === 'ready' && screenState.data.project !== null
                      ? screenState.data.project.name
                      : 'Проект'}
                  </Heading>
                </HStack>
              </StackItem>
              <SegmentedControl
                label="Сегмент поступлений"
                value={segment}
                onChange={(value) =>
                  // The control only offers the two segment values; any
                  // other string falls back to the default segment.
                  setSegment(value === HANDED_OVER_SEGMENT ? HANDED_OVER_SEGMENT : IN_STOCK_SEGMENT)
                }
                size="sm"
              >
                <SegmentedControlItem label="В наличии" value={IN_STOCK_SEGMENT} />
                <SegmentedControlItem
                  label="Отдан заказчику"
                  value={HANDED_OVER_SEGMENT}
                />
              </SegmentedControl>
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
      {/* Ticket #44: the handover sheet opens over this screen from a
          «в наличии» card's «Отдать» button (variant B: a sheet is not
          a separate page). */}
      <HandoverSheet
        apiClient={apiClient}
        isOpen={handoverTarget !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setHandoverTarget(null);
          }
        }}
        target={handoverTarget}
      />
    </>
  );
}