import { useCallback } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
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
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList';
import { Heading, Text } from '@astryxdesign/core/Text';
import type { ApiClient } from '../../api/api-client.js';
import { screenFrameStyles } from '../../screens/frame-styles.js';
import { PhotoThumbnail } from '../../screens/photo-thumbnail.js';
import { useScreenData } from '../../screens/screen-data.js';
import { DataLoadError, SkeletonRows } from '../../screens/screen-data-views.js';
import { ChangeLogEntryRow } from '../journal-entry.js';
import { PhotoReplaceAction } from './photo-replace/photo-replace-action.js';
import {
  fetchReceiptCardScreenData,
  parseReceiptIdParam,
  type ReceiptCardScreenData,
} from './receipt-card-data.js';
import { buildReceiptCardDetailView } from './receipt-card-view.js';
import { ReceiptEditAction } from './receipt-edit/receipt-edit-action.js';
import { DELETED_MARKER_LABEL } from './receipt-registry-rows.js';
import { ReceiptLifecycleActions } from './receipt-lifecycle/receipt-lifecycle-actions.js';

/**
 * The admin card screen (issue #50, spec #20): one card with every
 * field and its change history — the screen the registry row and the
 * journal row navigate to at /admin/receipts/:receiptId.
 *
 * The frame is the repo's established screen pattern (see
 * screens/main-screen.tsx and the admin screens of tickets #48–#55),
 * not a scaffolded template: the detail-page template candidate
 * carries a new icon dependency and a two-column rail this screen does
 * not need, and web/AGENTS.md forbids the StyleX compiler. The
 * component choices follow the template's own parts where they fit:
 * MetadataList for the key-value fields (the detail-page template's
 * record-information block) and List rows for the history (the
 * template's activity pattern; Astryx has no Timeline component).
 *
 * Fields: the photo (requestBlob + object URL through PhotoThumbnail —
 * an <img src> cannot carry the session header), тип носителя and
 * проект (joined by id with the справочники the loader fetched),
 * количество, именование, both notes, both dates with their authors
 * (the names come from the issue #50 detail extension), and the status
 * «В наличии» / «Отдан заказчику» derived from the dates through the
 * shared project-segments derivations — the same rule the mini app's
 * segment control uses (receipt-card-view.ts). A soft-deleted card is
 * marked «Удалён» next to the title: the deletedAt stamp of the detail
 * answer is the marker's source (participants never see deleted cards —
 * decision #3, enforced server-side).
 *
 * History: the card's change journal (GET /api/receipts/:id/log) as
 * ChangeLogEntryRow rows — the reusable renderer of issue #53, without
 * the card-opener callback (the row is already on its card, so it
 * renders without the navigation chevron). Every display decision of
 * the rows lives in journal-format.ts; the wording never forks between
 * the two journal sources.
 *
 * States: the shared screen lifecycle (screen-data.ts) — skeleton rows
 * while loading, the error banner with a retry on failure, and a human
 * «Карточка не найдена» state for the 404 of a stale or hand-made deep
 * link (the loader maps it to the not_found state). A route parameter
 * that is not a positive integer redirects to the registry before any
 * request goes out (parseReceiptIdParam). The refresh bus refetches
 * the screen after every save elsewhere, and the header actions
 * (#51, #52, #56) refetch it through the same bus.
 *
 * The screen itself is a read-only VIEW: it renders the fields and the
 * history and offers no action of its own. The header's action slot
 * hosts the three wave-4 action components — «Исправить»
 * (ReceiptEditAction, #51), «Удалить»/«Восстановить»
 * (ReceiptLifecycleActions, #52), and «Заменить фото»
 * (PhotoReplaceAction, #56) — each a self-contained attached module
 * that owns its request, feedback, and refresh.
 */

/** Number of skeleton rows shown while the card loads. */
const SKELETON_ROW_COUNT = 6;

/** Props of the admin card screen. */
export interface ReceiptCardScreenProps {
  /** The session API client (initData header attached); created once by the auth gate. */
  apiClient: ApiClient;
}

/**
 * Renders one card with its fields and change history.
 *
 * @param props The session API client.
 * @returns The framed card screen.
 */
export function ReceiptCardScreen({ apiClient }: ReceiptCardScreenProps) {
  const navigate = useNavigate();
  const { receiptId: receiptIdParam } = useParams<{ receiptId: string }>();
  // A hand-made or stale deep link never fetches; the redirect below
  // runs before any request goes out (the project screen's rule).
  const receiptId = parseReceiptIdParam(receiptIdParam);

  // The load effect, the retry, and the refresh-bus subscription are
  // the shared screen lifecycle (screen-data.ts).
  const loadScreenData = useCallback(async (): Promise<ReceiptCardScreenData> => {
    if (receiptId === null) {
      // Unreachable while the load is suspended; keeps the loader total.
      throw new Error('Cannot load a receipt card without an id');
    }
    return fetchReceiptCardScreenData(apiClient, receiptId);
  }, [apiClient, receiptId]);
  const { state: screenState, retry } = useScreenData<ReceiptCardScreenData>(
    loadScreenData,
    receiptId !== null,
  );

  if (receiptId === null) {
    return <Navigate to="/admin/receipts" replace />;
  }

  // The loaded card and its display lines, or null while the screen is
  // loading, failed, or the card is not found.
  const foundData =
    screenState.kind === 'ready' && screenState.data.kind === 'found' ? screenState.data : null;
  const cardView =
    foundData === null
      ? null
      : buildReceiptCardDetailView(foundData.card, {
          projectName:
            foundData.referenceNames.projectNameById.get(foundData.card.projectId) ??
            'Проект не найден',
          mediaTypeName:
            foundData.referenceNames.mediaTypeNameById.get(foundData.card.mediaTypeId) ??
            'Тип не найден',
        });

  /**
   * The content area for the current state: skeleton rows while
   * loading, the error banner on failure, the not-found state for a
   * missing card, and the fields plus the history when ready.
   */
  function renderContentArea() {
    if (screenState.kind === 'loading') {
      return <SkeletonRows rowCount={SKELETON_ROW_COUNT} />;
    }

    if (screenState.kind === 'failed') {
      return <DataLoadError onRetry={retry} />;
    }

    const screenData = screenState.data;
    if (screenData.kind === 'not_found') {
      return (
        <EmptyState
          title="Карточка не найдена"
          description="Такой карточки нет — возможно, ссылка устарела. Найдите карточку в реестре."
          actions={
            <Button
              label="К реестру карточек"
              variant="secondary"
              onClick={() => navigate('/admin/receipts')}
            />
          }
        />
      );
    }

    // cardView is non-null exactly when the found state is ready.
    if (cardView === null) {
      throw new Error('Unreachable: the found state always builds a card view');
    }

    return (
      <VStack gap={4} style={screenFrameStyles.paddedRegion}>
        {/* The card fields in the ticket's order; the values come from
            the pure view seam (receipt-card-view.ts), so the wording
            stays unit-tested. */}
        <MetadataList>
          <MetadataListItem label="Фото">
            <PhotoThumbnail
              apiClient={apiClient}
              photoPath={screenData.card.photoPath}
              alt={screenData.card.kind === 'own_media' ? 'Фото своих носителей' : 'Фото поступления'}
            />
          </MetadataListItem>
          <MetadataListItem label="Тип носителя">{cardView.typeLine}</MetadataListItem>
          <MetadataListItem label="Количество">{cardView.quantityLine}</MetadataListItem>
          <MetadataListItem label="Проект">{cardView.projectLine}</MetadataListItem>
          <MetadataListItem label="Именование">{cardView.namingLine}</MetadataListItem>
          <MetadataListItem label="Заметка поступления">{cardView.intakeNoteLine}</MetadataListItem>
          <MetadataListItem label="Дата поступления">{cardView.intakeDateLine}</MetadataListItem>
          <MetadataListItem label="Автор поступления">{cardView.intakeAuthorLine}</MetadataListItem>
          <MetadataListItem label="Дата отдачи">{cardView.handoverDateLine}</MetadataListItem>
          <MetadataListItem label="Автор отдачи">{cardView.handoverAuthorLine}</MetadataListItem>
          <MetadataListItem label="Заметка отдачи">{cardView.handoverNoteLine}</MetadataListItem>
          <MetadataListItem label="Статус">{cardView.statusLabel}</MetadataListItem>
        </MetadataList>

        {/* The card's change journal (glossary: «журнал изменений»):
            the reusable entry rows of issue #53, without the card-opener
            callback — the row is already on its card. */}
        <VStack gap={2}>
          <Heading level={2}>Журнал изменений</Heading>
          {screenData.history.length === 0 ? (
            <EmptyState
              title="Журнал изменений пуст"
              description="Здесь появятся все действия по карточке: создание, отдача, исправления, удаление и восстановление."
            />
          ) : (
            <List hasDividers>
              {screenData.history.map((entry) => (
                <ChangeLogEntryRow
                  key={entry.id}
                  entry={entry}
                  referenceNames={screenData.referenceNames}
                />
              ))}
            </List>
          )}
        </VStack>
      </VStack>
    );
  }

  return (
    <Layout
      height="fill"
      header={
        <LayoutHeader hasDivider>
          <HStack gap={3} vAlign="center" wrap="wrap">
            <Button
              label="Назад"
              variant="ghost"
              size="sm"
              icon={<Icon icon="chevronLeft" size="sm" />}
              onClick={() => navigate('/admin/receipts')}
            />
            <StackItem size="fill">
              <VStack gap={1}>
                <Heading level={1}>{cardView?.titleLine ?? 'Карточка'}</Heading>
                {cardView === null ? null : (
                  <HStack gap={2} vAlign="center">
                    <Text color="secondary">{cardView.statusLabel}</Text>
                    {/* The deletion marker: the deletedAt stamp of the
                        detail answer, the same «Удалён» wording the
                        registry rows use (receipt-registry-rows.ts). */}
                    {cardView.isDeleted ? (
                      <Text type="label" weight="semibold">
                        {DELETED_MARKER_LABEL}
                      </Text>
                    ) : null}
                  </HStack>
                )}
              </VStack>
            </StackItem>
            {/* The header's action slot: the three wave-4 action
                components render here once the card is ready —
                «Исправить» (#51), «Удалить»/«Восстановить» (#52),
                «Заменить фото» (#56). The screen itself stays a
                read-only view. */}
            {/* Issue #52: the lifecycle actions — «Удалить» for a live
                card, «Восстановить» for a deleted one. The component is
                self-contained (confirmation dialog, request, failure
                copy, refresh-bus emit); the delete stamp of the detail
                answer decides which action renders. It shows only once
                the card is ready. */}
            {foundData !== null ? (
              <ReceiptLifecycleActions
                apiClient={apiClient}
                receiptId={receiptId}
                cardTitle={cardView?.titleLine ?? 'Карточка'}
                deletedAt={foundData.card.deletedAt}
              />
            ) : null}
            {foundData !== null ? (
              <PhotoReplaceAction apiClient={apiClient} card={foundData.card} onReplaced={retry} />
            ) : null}
            {/* Ticket #51: the «Исправить» correction action; onSaved
                wires the screen's refetch — the save ritual's bus emit
                refetches this screen through useScreenData as well, and
                the two signals batch into one refetch. */}
            {foundData !== null ? (
              <ReceiptEditAction apiClient={apiClient} card={foundData.card} onSaved={retry} />
            ) : null}
          </HStack>
        </LayoutHeader>
      }
      content={
        <LayoutContent role="main" padding={0}>
          {/* The content stack fills its region; the props are the
              documented equivalents of the shared frame styles
              (screens/frame-styles.ts contentFill / rows). */}
          <VStack gap={0} height="100%" minHeight={0}>
            <StackItem size="fill" isScrollable>
              {renderContentArea()}
            </StackItem>
          </VStack>
        </LayoutContent>
      }
    />
  );
}