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
import { Grid } from '@astryxdesign/core/Grid';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import type { ISODateString } from '@astryxdesign/core/Calendar';
import { DateInput } from '@astryxdesign/core/DateInput';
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
import { formatMatchedNamings } from '../format/matched-namings.js';
import { formatReceiptCount } from '../format/receipt-count.js';
import { formatStockSummaryLine } from '../format/stock-summary.js';
import {
  filterRegistryProjects,
  hasActiveRegistryFilters,
  NO_DATE_FILTERS,
  type MatchedProjectRow,
  type RegistryDateFilters,
} from './registry-filters.js';
import { normalizeSearchText } from './search-normalization.js';
import type { SegmentValue } from './project-segments.js';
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
 *   whole-registry counter of GET /api/receipts; the counter is
 *   filter-independent, so the line never changes while the list
 *   below narrows;
 * - the project rows (name, receipt count, thumbnail) from
 *   GET /api/projects, navigating to /project/:projectId on click
 *   (the screen content itself is ticket #43);
 * - the «В наличии / Отдан заказчику» segment (GLOSSARY.md terms,
 *   never the prototype's «в работе / архив») reshaping the list
 *   client-side — statuses are derived from card dates, the server
 *   has no segment filter (see project-segments.ts);
 * - the registry search and filters (ticket #42): the search field
 *   narrows the list by project name and by именование, the date
 *   fields narrow it by the intake and handover periods, and
 *   everything combines with the segment as one AND of card-level predicates
 *   (registry-filters.ts — the server has no search or segment
 *   parameter, and the list has no pagination, so the whole list is
 *   fetched and filtered in the browser). A card matching by
 *   именование carries its naming into the project row («Найдено: …»),
 *   which is how story 9 shows where the carrier was found; clicking
 *   the row jumps to the project.
 *
 * Loading shows skeleton rows, an empty list an EmptyState, and a
 * failed load an error Banner with a retry (the screen has no partial
 * state). After every action the intake sheet emits dataRefreshBus
 * (решение #5: the summary and lists refresh immediately), and this
 * screen refetches on every notification; the active filters survive
 * a refetch and apply to the fresh data.
 */

/** Segment values; the visible labels are GLOSSARY.md terms. */
const IN_STOCK_SEGMENT: SegmentValue = 'in-stock';
const HANDED_OVER_SEGMENT: SegmentValue = 'handed-over';

/** Number of skeleton rows shown while the data loads. */
const SKELETON_ROW_COUNT = 5;

/**
 * The four date-bound fields of the filter row, in display order:
 * one pair of inclusive bounds per business date (story 10). The
 * labels name the date in GLOSSARY.md terms («поступление», «отдача»).
 */
const DATE_FILTER_FIELDS: ReadonlyArray<{ key: keyof RegistryDateFilters; label: string }> = [
  { key: 'intakeDateFrom', label: 'Поступление с' },
  { key: 'intakeDateTo', label: 'Поступление по' },
  { key: 'handoverDateFrom', label: 'Отдача с' },
  { key: 'handoverDateTo', label: 'Отдача по' },
];

/** The screen's data lifecycle: loading, ready with payloads, or failed. */
type MainScreenState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: MainScreenData }
  | { kind: 'failed' };

/** The empty-state copy: title, the one explanatory line, and whether the reset action fits. */
interface EmptyStateCopy {
  readonly title: string;
  readonly description: string;
  /** True only for the filtered-empty state: the query or the date bounds caused it. */
  readonly offersFilterReset: boolean;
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
  // The date bounds of the registry filter (ticket #42, story 10);
  // unset bounds leave the corresponding date unconstrained.
  const [dateFilters, setDateFilters] = useState<RegistryDateFilters>(NO_DATE_FILTERS);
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

  // The search query in its normalized form (the single seam the
  // filter expects); '' deactivates the search.
  const normalizedQuery = normalizeSearchText(searchText);
  const hasActiveFilters = hasActiveRegistryFilters(normalizedQuery, dateFilters);
  // Search, date bounds, and segment as one AND of card-level
  // predicates (registry-filters.ts): the rows keep the project order.
  const matchedRows =
    screenState.kind === 'ready'
      ? filterRegistryProjects(
          screenState.data.projects,
          screenState.data.receipts,
          segment,
          normalizedQuery,
          dateFilters,
        )
      : [];

  /** Clears the search and the date bounds; the segment stays put. */
  function resetRegistryFilters() {
    setSearchText('');
    setDateFilters(NO_DATE_FILTERS);
  }

  /**
   * The empty-state copy for the ready state. Three conditions and
   * each says why (EmptyState guidance: be specific about what is
   * empty and what comes next): a registry without projects, a
   * filtered registry without matches (the search or the date bounds
   * caused it — the reset action offers the way out), and a segment
   * without projects.
   */
  function emptyStateCopy(): EmptyStateCopy {
    if (screenState.kind !== 'ready') {
      // Unreachable in the ready branch; typed total anyway.
      return { title: '', description: '', offersFilterReset: false };
    }
    if (screenState.data.projects.length === 0) {
      return {
        title: 'Проектов пока нет',
        description: 'Проекты появляются здесь вместе с первым поступлением.',
        offersFilterReset: false,
      };
    }
    if (hasActiveFilters) {
      return {
        title: 'Ничего не найдено',
        description: 'По запросу и фильтрам нет совпадений. Измените запрос или сбросьте фильтры.',
        offersFilterReset: true,
      };
    }
    return {
      title: 'В этом сегменте проектов нет',
      description:
        segment === IN_STOCK_SEGMENT
          ? 'Сюда попадают проекты, у которых есть поступления в наличии.'
          : 'Сюда попадают проекты, у которых есть поступления, отданные заказчику.',
      offersFilterReset: false,
    };
  }

  /**
   * The meta line of one project row. Without filters it is the
   * project's receipt count as ticket #41 showed it; while a filter is
   * active it reports what the filter found inside the project — the
   * matched именование when the search hit an именование (story 9: the
   * participant sees where the carrier was found), otherwise the count
   * of the cards that passed every filter in the current segment.
   */
  function projectRowDescription(row: MatchedProjectRow): string {
    if (normalizedQuery !== '' && row.matchedNamings.length > 0) {
      return formatMatchedNamings(row.matchedNamings);
    }
    if (hasActiveFilters) {
      return formatReceiptCount(row.matchedReceiptCount);
    }
    return formatReceiptCount(row.project.receiptsCount);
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

    if (matchedRows.length === 0) {
      const copy = emptyStateCopy();
      return (
        <EmptyState
          title={copy.title}
          description={copy.description}
          actions={
            copy.offersFilterReset ? (
              <Button label="Сбросить фильтры" variant="secondary" onClick={resetRegistryFilters} />
            ) : undefined
          }
        />
      );
    }

    return (
      <List hasDividers>
        {matchedRows.map((row) => (
          <ListItem
            key={row.project.id}
            itemKey={row.project.id}
            label={row.project.name}
            description={projectRowDescription(row)}
            startContent={
              <ProjectThumbnail
                apiClient={apiClient}
                photoPath={row.project.photoPath}
                projectName={row.project.name}
              />
            }
            endContent={<Icon icon="chevronRight" size="sm" color="secondary" />}
            onClick={() => navigate(`/project/${row.project.id}`)}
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
            {/* The date filters of the registry (ticket #42, story 10):
                one pair of inclusive bounds per business date, always
                visible so the narrowing is discoverable; they combine
                with the search and the segment (registry-filters.ts).
                Dates are business dates ('YYYY-MM-DD'), shown as the
                server writes them (format="system_date"), with the
                Russian week start. */}
            <Grid columns={{ minWidth: 150, max: 4 }} gap={3} style={screenFrameStyles.filterRow}>
              {DATE_FILTER_FIELDS.map((field) => (
                <DateInput
                  key={field.key}
                  label={field.label}
                  // DateInput types its value as the narrow ISODateString
                  // template; the filter state keeps plain strings to
                  // match the domain date types (api/types.ts), and
                  // every value here comes back from DateInput's own
                  // onChange, so it is always a valid ISO date.
                  value={dateFilters[field.key] as ISODateString | undefined}
                  onChange={(value) =>
                    setDateFilters((current) => ({ ...current, [field.key]: value }))
                  }
                  format="system_date"
                  size="sm"
                  hasClear
                  weekStartsOn="mon"
                  width="100%"
                />
              ))}
              {/* The reset affordance appears only while a filter is
                  active; the segment is not a registry filter and
                  survives the reset. */}
              {hasActiveFilters ? (
                <Button
                  label="Сбросить фильтры"
                  variant="secondary"
                  size="sm"
                  onClick={resetRegistryFilters}
                />
              ) : null}
            </Grid>
            <StackItem size="fill" style={screenFrameStyles.rows}>
              {renderRowsArea()}
            </StackItem>
          </VStack>
        </LayoutContent>
      }
    />
  );
}