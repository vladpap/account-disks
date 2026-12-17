import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutHeader,
  StackItem,
  VStack,
} from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { List, ListItem } from '@astryxdesign/core/List';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@astryxdesign/core/SegmentedControl';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { ApiClient } from '../api/api-client.js';
import { fetchMainScreenData, type MainScreenData } from '../api/main-screen-data.js';
import { dataRefreshBus } from '../data/refresh-bus.js';
import { formatReceiptCount } from '../format/receipt-count.js';
import { formatStockSummaryLine } from '../format/stock-summary.js';
import { filterProjectsBySegment, type SegmentValue } from './project-segments.js';
import { ProjectThumbnail } from './project-thumbnail.js';
import { screenFrameStyles } from './frame-styles.js';

/**
 * Main screen of the participant mini app (issue #41, spec #19
 * variant B «По проектам»).
 *
 * The frame is the ticket #40 incident-console scaffold (header with
 * title and segment | search row | edge-to-edge rows area); this ticket
 * fills the frame with the real data:
 *
 * - the summary «В наличии: N поступлений · M проектов» under the
 *   title — pinned verbatim by decision #5, values from the
 *   whole-registry counter of GET /api/receipts;
 * - the project rows (name, receipt count, thumbnail) from
 *   GET /api/projects, navigating to /project/:projectId on click
 *   (the screen content itself is ticket #43);
 * - the «В наличии / Отдан заказчику» segment (GLOSSARY.md terms,
 *   never the prototype's «в работе / архив») reshaping the list
 *   client-side — statuses are derived from card dates, the server
 *   has no segment filter (see project-segments.ts).
 *
 * Loading shows skeleton rows, an empty list an EmptyState, and a
 * failed load an error Banner with a retry (the screen has no partial
 * state). After every action the intake sheet emits dataRefreshBus
 * (решение #5: the summary and lists refresh immediately), and this
 * screen refetches on every notification. The search field stays inert
 * until ticket #42.
 */

/** Segment values; the visible labels are GLOSSARY.md terms. */
const IN_STOCK_SEGMENT: SegmentValue = 'in-stock';
const HANDED_OVER_SEGMENT: SegmentValue = 'handed-over';

/** Number of skeleton rows shown while the data loads. */
const SKELETON_ROW_COUNT = 5;

/** The screen's data lifecycle: loading, ready with payloads, or failed. */
type MainScreenState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: MainScreenData }
  | { kind: 'failed' };

/** The empty-state copy: title plus the one explanatory line. */
interface EmptyStateCopy {
  readonly title: string;
  readonly description: string;
}

/** Props of the main screen. */
export interface MainScreenProps {
  /** The session API client (initData header attached); created once by the auth gate. */
  apiClient: ApiClient;
}

/**
 * The main screen: the project list with the stock summary and segment.
 *
 * @param props The session API client.
 * @returns The framed main screen fed by GET /api/projects and
 *   GET /api/receipts.
 */
export function MainScreen({ apiClient }: MainScreenProps) {
  const navigate = useNavigate();
  const [segment, setSegment] = useState<SegmentValue>(IN_STOCK_SEGMENT);
  const [searchText, setSearchText] = useState('');
  const [screenState, setScreenState] = useState<MainScreenState>({ kind: 'loading' });
  // Bumping the attempt re-runs the load effect: the retry path of the
  // error banner.
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let isEffectCurrent = true;
    setScreenState({ kind: 'loading' });
    fetchMainScreenData(apiClient)
      .then((data) => {
        if (isEffectCurrent) {
          setScreenState({ kind: 'ready', data });
        }
      })
      .catch(() => {
        // One error state for both endpoints: the screen has no
        // meaningful partial data (the segment needs the cards, the
        // summary needs the counter).
        if (isEffectCurrent) {
          setScreenState({ kind: 'failed' });
        }
      });
    return () => {
      isEffectCurrent = false;
    };
  }, [apiClient, loadAttempt]);

  // The intake sheet (ticket #45) emits the refresh bus on every save
  // (решение #5: the summary and lists refresh immediately); the screen
  // refetches on each notification. The unsubscribe runs on unmount, so
  // a remounted screen never double-fetches (the bus contract in
  // refresh-bus.ts).
  useEffect(() => {
    const unsubscribeFromRefresh = dataRefreshBus.subscribe(() => {
      setLoadAttempt((attempt) => attempt + 1);
    });
    return unsubscribeFromRefresh;
  }, []);

  const visibleProjects =
    screenState.kind === 'ready'
      ? filterProjectsBySegment(screenState.data.projects, screenState.data.receipts, segment)
      : [];

  /**
   * The empty-state copy for the ready state: a registry without
   * projects is a different condition from a segment without projects,
   * and each says why (EmptyState guidance: be specific about what is
   * empty and what comes next).
   */
  function emptyStateCopy(): EmptyStateCopy {
    if (screenState.kind !== 'ready') {
      // Unreachable in the ready branch; typed total anyway.
      return { title: '', description: '' };
    }
    if (screenState.data.projects.length === 0) {
      return {
        title: 'Проектов пока нет',
        description: 'Проекты появляются здесь вместе с первым поступлением.',
      };
    }
    return {
      title: 'В этом сегменте проектов нет',
      description:
        segment === IN_STOCK_SEGMENT
          ? 'Сюда попадают проекты, у которых есть поступления в наличии.'
          : 'Сюда попадают проекты, у которых есть поступления, отданные заказчику.',
    };
  }

  /**
   * The rows area content for the current state: skeleton rows while
   * loading, the error banner on failure, the project list or an
   * empty state when ready.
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

    if (visibleProjects.length === 0) {
      const copy = emptyStateCopy();
      return <EmptyState title={copy.title} description={copy.description} />;
    }

    return (
      <List hasDividers>
        {visibleProjects.map((project) => (
          <ListItem
            key={project.id}
            itemKey={project.id}
            label={project.name}
            description={formatReceiptCount(project.receiptsCount)}
            startContent={
              <ProjectThumbnail
                apiClient={apiClient}
                photoPath={project.photoPath}
                projectName={project.name}
              />
            }
            endContent={<Icon icon="chevronRight" size="sm" color="secondary" />}
            onClick={() => navigate(`/project/${project.id}`)}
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
              <VStack gap={1}>
                <Heading level={1}>Проекты</Heading>
                {screenState.kind === 'ready' ? (
                  <Text color="secondary">
                    {formatStockSummaryLine(
                      screenState.data.counter.receiptsInStock,
                      screenState.data.counter.projectsInStock,
                    )}
                  </Text>
                ) : null}
              </VStack>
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
            <HStack style={screenFrameStyles.searchRow}>
              <StackItem size="fill">
                {/* The search filter itself is ticket #42; the field
                    stays inert until then. */}
                <TextInput
                  type="search"
                  label="Поиск"
                  isLabelHidden
                  value={searchText}
                  onChange={setSearchText}
                  enterKeyHint="search"
                  hasClear
                  startIcon="search"
                  placeholder="Проект или именование"
                  width="100%"
                />
              </StackItem>
            </HStack>
            <StackItem size="fill" style={screenFrameStyles.rows}>
              {renderRowsArea()}
            </StackItem>
          </VStack>
        </LayoutContent>
      }
    />
  );
}