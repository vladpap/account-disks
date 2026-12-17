import { useCallback, useState } from 'react';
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
import { Button } from '@astryxdesign/core/Button';
import type { ISODateString } from '@astryxdesign/core/Calendar';
import { DateInput } from '@astryxdesign/core/DateInput';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { List, ListItem } from '@astryxdesign/core/List';
import { Selector } from '@astryxdesign/core/Selector';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { ApiClient } from '../../api/api-client.js';
import {
  NO_DATE_FILTERS,
  type RegistryDateFilters,
} from '../../screens/registry-filters.js';
import { normalizeSearchText } from '../../screens/search-normalization.js';
import { screenFrameStyles } from '../../screens/frame-styles.js';
import { useScreenData } from '../../screens/screen-data.js';
import { DataLoadError, SkeletonRows } from '../../screens/screen-data-views.js';
import { PhotoThumbnail } from '../../screens/photo-thumbnail.js';
import {
  fetchAdminReceiptRegistryData,
  type AdminReceiptRegistryData,
} from './receipt-registry-data.js';
import {
  filterAdminReceipts,
  hasActiveAdminRegistryFilters,
  type AdminRegistryFilters,
} from './receipt-registry-filters.js';
import {
  buildAdminReceiptRowView,
  DELETED_MARKER_LABEL,
} from './receipt-registry-rows.js';

/**
 * The full card registry of the admin CRM (issue #49, spec #20):
 * every card of the system as dense rows, deleted cards included and
 * visibly marked «Удалён» — this screen is the only place where
 * deleted cards are visible at all (participants never receive them;
 * the visibility rule is enforced server-side, and the admin role gate
 * lives in the app shell one level up).
 *
 * The frame is the repo's established screen pattern (see
 * screens/main-screen.tsx), not a scaffolded template: the admin
 * section frame landed in ticket #48 with the same Layout pattern, and
 * the table-page template candidate carries scope this ticket does not
 * need (PowerSearch, sorting, column popovers, a new icon dependency).
 *
 * Data: fetchAdminReceiptRegistryData loads GET /api/receipts (the
 * whole list — administrators receive deleted cards with deletedAt
 * set), GET /api/projects, and GET /api/media-types in parallel. The
 * search and the filters narrow the fetched list client-side
 * (receipt-registry-filters.ts) — the server has no free-text search,
 * the list has no pagination, and the participant registry filters the
 * same way (the ticket pins the search semantics to the mini app's:
 * the project name and the именование, normalized the same way). The
 * filters are the project, the intake date range, and the handover
 * date range; they combine with the search as one AND.
 *
 * Rows: dense List rows (the Astryx rule — rows, never Card-wrapped
 * lists) with the photo as start content, the именование (or «тип ·
 * количество шт.») as the label, the deletion marker and the meta
 * line as the description, and a chevron — clicking a row opens the
 * card at /admin/receipts/:receiptId. That detail route is registered
 * by ticket #50; until it lands, the admin section's catch-all sends
 * the navigation back to the section landing (expected intermediate
 * state).
 *
 * States: loading shows skeleton rows, an empty registry or a
 * filtered-empty list an EmptyState (with a reset action when a filter
 * caused it), and a failed load the error banner with a retry. The
 * screen refetches on every dataRefreshBus notification, so the
 * delete/restore actions (ticket #52) refresh this list immediately;
 * the active filters survive a refetch and apply to the fresh data.
 */

/** Number of skeleton rows shown while the data loads. */
const SKELETON_ROW_COUNT = 5;

/**
 * The four date-bound fields of the filter row, in display order:
 * one pair of inclusive bounds per business date. Mirrors the main
 * screen's filter fields (screens/main-screen.tsx); the labels name
 * the date in GLOSSARY.md terms («поступление», «отдача»).
 */
const DATE_FILTER_FIELDS: ReadonlyArray<{ key: keyof RegistryDateFilters; label: string }> = [
  { key: 'intakeDateFrom', label: 'Поступление с' },
  { key: 'intakeDateTo', label: 'Поступление по' },
  { key: 'handoverDateFrom', label: 'Отдача с' },
  { key: 'handoverDateTo', label: 'Отдача по' },
];

/** The empty-state copy: title, the one explanatory line, and whether the reset action fits. */
interface EmptyStateCopy {
  readonly title: string;
  readonly description: string;
  /** True only for the filtered-empty state: the search or a filter caused it. */
  readonly offersFilterReset: boolean;
}

/** Props of the admin registry screen. */
export interface AdminReceiptRegistryScreenProps {
  /** The session API client (initData header attached); created once by the auth gate. */
  apiClient: ApiClient;
}

/**
 * The admin registry screen: all cards, deleted ones marked, with the
 * search and the filters over the fetched list.
 *
 * @param props The session API client.
 * @returns The framed registry screen.
 */
export function AdminReceiptRegistryScreen({ apiClient }: AdminReceiptRegistryScreenProps) {
  const navigate = useNavigate();
  const [searchText, setSearchText] = useState('');
  // The project filter as the Selector's string value; null is «all
  // projects» (the Selector's hasClear semantics).
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [dateFilters, setDateFilters] = useState<RegistryDateFilters>(NO_DATE_FILTERS);

  // The load effect, the retry, and the refresh-bus subscription are
  // the shared screen lifecycle (screen-data.ts): saves from the card
  // screen emit the bus and this list refetches on each notification.
  const loadScreenData = useCallback(
    () => fetchAdminReceiptRegistryData(apiClient),
    [apiClient],
  );
  const { state: screenState, retry } = useScreenData<AdminReceiptRegistryData>(loadScreenData);

  // The search query in its normalized form (the single seam the filter
  // expects); '' deactivates the search.
  const normalizedQuery = normalizeSearchText(searchText);
  const filters: AdminRegistryFilters = {
    normalizedQuery,
    projectIdFilter: projectFilter === null ? undefined : Number(projectFilter),
    dateFilters,
  };
  const hasActiveFilters = hasActiveAdminRegistryFilters(filters);
  const matchedReceipts =
    screenState.kind === 'ready'
      ? filterAdminReceipts(screenState.data.receipts, screenState.data.projects, filters)
      : [];

  /** Clears the search, the project filter, and the date bounds. */
  function resetRegistryFilters() {
    setSearchText('');
    setProjectFilter(null);
    setDateFilters(NO_DATE_FILTERS);
  }

  /**
   * The project filter options from the loaded project list; empty
   * while the data is not ready (the selector then shows only its
   * placeholder — «Все проекты» — which is also the no-filter state).
   */
  function projectSelectorOptions() {
    if (screenState.kind !== 'ready') {
      return [];
    }
    return screenState.data.projects.map((project) => ({
      value: String(project.id),
      label: project.name,
    }));
  }

  /**
   * The empty-state copy for the ready state (EmptyState guidance: be
   * specific about what is empty and what comes next): a registry
   * without any cards, and a filtered registry without matches (the
   * search or a filter caused it — the reset action offers the way
   * out).
   */
  function emptyStateCopy(): EmptyStateCopy {
    if (screenState.kind !== 'ready') {
      // Unreachable in the ready branch; typed total anyway.
      return { title: '', description: '', offersFilterReset: false };
    }
    if (screenState.data.receipts.length === 0) {
      return {
        title: 'Карточек пока нет',
        description: 'Карточки появляются здесь при первом поступлении или сдаче своих носителей.',
        offersFilterReset: false,
      };
    }
    return {
      title: 'Ничего не найдено',
      description: 'По запросу и фильтрам нет совпадений. Измените запрос или сбросьте фильтры.',
      offersFilterReset: hasActiveFilters,
    };
  }

  /**
   * The rows area content for the current state: skeleton rows while
   * loading, the error banner on failure, the card rows or an empty
   * state when ready.
   */
  function renderRowsArea() {
    if (screenState.kind === 'loading') {
      return <SkeletonRows rowCount={SKELETON_ROW_COUNT} />;
    }

    if (screenState.kind === 'failed') {
      return <DataLoadError onRetry={retry} />;
    }

    if (matchedReceipts.length === 0) {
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

    const projectNameById = new Map<number, string>(
      screenState.data.projects.map((project) => [project.id, project.name]),
    );
    const mediaTypeNameById = new Map<number, string>(
      screenState.data.mediaTypes.map((mediaType) => [mediaType.id, mediaType.name]),
    );

    return (
      <List hasDividers>
        {matchedReceipts.map((receipt) => {
          const rowView = buildAdminReceiptRowView(receipt, {
            projectName: projectNameById.get(receipt.projectId) ?? 'Проект не найден',
            mediaTypeName: mediaTypeNameById.get(receipt.mediaTypeId) ?? 'Тип не найден',
          });
          return (
            <ListItem
              key={receipt.id}
              itemKey={receipt.id}
              align="start"
              label={rowView.labelLine}
              startContent={
                <PhotoThumbnail
                  apiClient={apiClient}
                  photoPath={receipt.photoPath}
                  alt={receipt.kind === 'own_media' ? 'Фото своих носителей' : 'Фото поступления'}
                />
              }
              description={
                <VStack gap={1}>
                  {rowView.isDeleted ? (
                    <Text type="label" weight="semibold">
                      {DELETED_MARKER_LABEL}
                    </Text>
                  ) : null}
                  <Text type="supporting">{rowView.metaLine}</Text>
                </VStack>
              }
              endContent={<Icon icon="chevronRight" size="sm" color="secondary" />}
              onClick={() => navigate(`/admin/receipts/${receipt.id}`)}
            />
          );
        })}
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
                <Heading level={1}>Реестр карточек</Heading>
                <Text color="secondary">Все карточки, включая удалённые</Text>
              </VStack>
            </StackItem>
          </HStack>
        </LayoutHeader>
      }
      content={
        <LayoutContent role="main" padding={0}>
          {/* The content stack fills its region; the props are the
              documented equivalents of the shared frame styles
              (screens/frame-styles.ts contentFill). */}
          <VStack gap={0} height="100%" minHeight={0}>
            <HStack padding={3}>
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
            {/* The registry filters (issue #49): the project selector
                and one pair of inclusive date bounds per business date,
                always visible so the narrowing is discoverable; they
                combine with the search as one AND
                (receipt-registry-filters.ts). Dates are business dates
                ('YYYY-MM-DD'), shown as the server writes them
                (format="system_date"), with the Russian week start.
                The row keeps the shared token-only frame style: Grid
                has no padding prop, so the tokens are the documented
                fallback (screens/frame-styles.ts filterRow). */}
            <Grid
              columns={{ minWidth: 160, max: 3 }}
              gap={3}
              style={screenFrameStyles.filterRow}
            >
              <Selector
                label="Проект"
                options={projectSelectorOptions()}
                value={projectFilter}
                onChange={setProjectFilter}
                hasClear
                placeholder="Все проекты"
                size="sm"
                width="100%"
              />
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
              {/* The reset affordance appears only while a filter is active. */}
              {hasActiveFilters ? (
                <Button
                  label="Сбросить фильтры"
                  variant="secondary"
                  size="sm"
                  onClick={resetRegistryFilters}
                />
              ) : null}
            </Grid>
            {/* The rows region: the documented complete scroll region
                (size="fill" isScrollable) — the prop equivalent of the
                shared frame style (screens/frame-styles.ts rows). */}
            <StackItem size="fill" isScrollable>
              {renderRowsArea()}
            </StackItem>
          </VStack>
        </LayoutContent>
      }
    />
  );
}