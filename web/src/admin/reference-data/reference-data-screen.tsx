import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutHeader,
  StackItem,
  VStack,
} from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Heading, Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { ADMIN_SECTION_ROOT_PATH } from '../admin-nav.js';
import type { ApiClient } from '../../api/api-client.js';
import type { MediaTypeSummary, ProjectSummary } from '../../api/types.js';
import { confirmSuccessfulSave } from '../../forms/form-data.js';
import { formatReceiptCount } from '../../format/receipt-count.js';
import { DataLoadError, SkeletonRows } from '../../screens/screen-data-views.js';
import { useScreenData } from '../../screens/screen-data.js';
import { screenFrameStyles } from '../../screens/frame-styles.js';
import {
  ReferenceDataEditorSheet,
  type ReferenceDataEditor,
} from './reference-data-editor-sheet.js';
import { mapReferenceDataFailureToMessage } from './reference-data-errors.js';
import {
  fetchReferenceDataLists,
  type ReferenceDataLists,
} from './reference-data-lists.js';

/**
 * The справочники screen (issue #54, spec #20): the project and the
 * media-type reference lists in one admin screen.
 *
 * Projects: rename only — creation stays with the participants at
 * intake (решение #12), and a rename is a cascade (решение #7): the
 * new name applies to every card of the project at once, so the screen
 * warns about it in a confirmation dialog before saving. The server
 * writes no journal rows for a rename (by design).
 *
 * Media types: add and rename; there is deliberately no delete
 * affordance anywhere — cards reference type ids (решение #12).
 *
 * The frame is the repo's established Layout/LayoutHeader pattern
 * (screens/main-screen.tsx), not a scaffolded shell template —
 * web/AGENTS.md forbids the StyleX compiler. Both lists load through
 * useScreenData, whose refresh-bus subscription makes every save
 * refetch both lists at once (решение #5: the lists refresh
 * immediately). Failures map through the screen's own copy records
 * (reference-data-errors.ts) into human Russian text.
 */

/** Props of the справочники screen. */
export interface ReferenceDataScreenProps {
  /**
   * The session API client (initData header attached), threaded from
   * the admin section frame.
   */
  apiClient: ApiClient;
}

/** Number of skeleton rows shown while the lists load. */
const SKELETON_ROW_COUNT = 4;

/** A project rename waiting for the cascade confirmation. */
interface PendingProjectRename {
  /** The project being renamed. */
  readonly project: ProjectSummary;
  /** The validated new name the confirmation covers. */
  readonly name: string;
}

/**
 * Renders the справочники screen.
 *
 * @param props The session API client for the list endpoints.
 * @returns The framed screen with the two lists, the editor sheet,
 *   and the cascade-confirmation dialog.
 */
export function ReferenceDataScreen({ apiClient }: ReferenceDataScreenProps) {
  const navigate = useNavigate();
  const showToast = useToast();

  const loadScreenData = useCallback(
    (): Promise<ReferenceDataLists> => fetchReferenceDataLists(apiClient),
    [apiClient],
  );
  const { state: screenState, retry } = useScreenData<ReferenceDataLists>(loadScreenData);

  // The editing action the sheet is open for (null = closed); the
  // project rename additionally stages a confirmation before saving.
  const [activeEditor, setActiveEditor] = useState<ReferenceDataEditor | null>(null);
  const [pendingProjectRename, setPendingProjectRename] = useState<PendingProjectRename | null>(null);
  const [isRenamingProject, setIsRenamingProject] = useState(false);
  const [isSavingMediaType, setIsSavingMediaType] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  /** Closes the editor sheet and clears its failure copy. */
  const closeEditor = useCallback((): void => {
    setActiveEditor(null);
    setSaveError(null);
  }, []);

  /**
   * Handles the validated name of the open editor: a project rename
   * stages the cascade confirmation; the media-type actions save
   * directly (POST to add, PATCH to rename).
   *
   * @param name The validated, trimmed name from the editor sheet.
   */
  const handleSubmitName = useCallback(
    async (name: string): Promise<void> => {
      setSaveError(null);
      if (activeEditor === null) {
        return;
      }
      if (activeEditor.kind === 'renameProject') {
        setPendingProjectRename({ project: activeEditor.project, name });
        return;
      }
      const mediaTypeId =
        activeEditor.kind === 'renameMediaType' ? activeEditor.mediaType.id : null;
      setIsSavingMediaType(true);
      try {
        if (mediaTypeId === null) {
          await apiClient.request<unknown>('/api/media-types', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name }),
          });
        } else {
          await apiClient.request<unknown>(`/api/media-types/${mediaTypeId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name }),
          });
        }
        // Решение #5: confirm the save and refresh both lists at once.
        confirmSuccessfulSave(showToast, closeEditor);
      } catch (error) {
        setSaveError(mapReferenceDataFailureToMessage(error));
      } finally {
        setIsSavingMediaType(false);
      }
    },
    [activeEditor, apiClient, closeEditor, showToast],
  );

  /**
   * Saves the staged project rename (PATCH /api/projects/:id) after
   * the cascade confirmation. On failure the dialog closes and the
   * sheet stays open showing the Russian copy, so the name can be
   * corrected and confirmed again.
   */
  const confirmProjectRename = useCallback(async (): Promise<void> => {
    if (pendingProjectRename === null) {
      return;
    }
    setIsRenamingProject(true);
    try {
      await apiClient.request<unknown>(`/api/projects/${pendingProjectRename.project.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: pendingProjectRename.name }),
      });
      confirmSuccessfulSave(showToast, () => {
        setPendingProjectRename(null);
        closeEditor();
      });
    } catch (error) {
      setSaveError(mapReferenceDataFailureToMessage(error));
      setPendingProjectRename(null);
    } finally {
      setIsRenamingProject(false);
    }
  }, [apiClient, closeEditor, pendingProjectRename, showToast]);

  /**
   * The content area for the current state: skeleton rows while
   * loading, the error banner on failure, the two sections when ready.
   */
  function renderContentArea() {
    if (screenState.kind === 'loading') {
      return <SkeletonRows rowCount={SKELETON_ROW_COUNT} />;
    }
    if (screenState.kind === 'failed') {
      return <DataLoadError onRetry={retry} />;
    }
    return (
      <ReferenceDataSections
        lists={screenState.data}
        onRenameProject={(project) => {
          setSaveError(null);
          setActiveEditor({ kind: 'renameProject', project });
        }}
        onRenameMediaType={(mediaType) => {
          setSaveError(null);
          setActiveEditor({ kind: 'renameMediaType', mediaType });
        }}
        onAddMediaType={() => {
          setSaveError(null);
          setActiveEditor({ kind: 'addMediaType' });
        }}
      />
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
                <VStack gap={1}>
                  <Heading level={1}>Справочники</Heading>
                  <Text color="secondary">Проекты и типы носителей</Text>
                </VStack>
              </StackItem>
              <Button
                label="Вернуться в CRM"
                variant="secondary"
                size="sm"
                onClick={() => navigate(ADMIN_SECTION_ROOT_PATH)}
              />
            </HStack>
          </LayoutHeader>
        }
        content={
          <LayoutContent role="main" padding={0}>
            <VStack gap={0} style={screenFrameStyles.contentFill}>
              <StackItem size="fill" style={screenFrameStyles.rows}>
                <VStack gap={5} style={screenFrameStyles.paddedRegion}>
                  {renderContentArea()}
                </VStack>
              </StackItem>
            </VStack>
          </LayoutContent>
        }
      />
      <ReferenceDataEditorSheet
        editor={activeEditor}
        onClose={closeEditor}
        onSubmitName={handleSubmitName}
        isSubmitting={isSavingMediaType}
        error={saveError}
      />
      {/* The cascade warning (spec #20, «UI предупреждает о каскаде»):
          a project rename changes the name in every card of the
          project at once, so the screen asks before it saves. */}
      <AlertDialog
        isOpen={pendingProjectRename !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setPendingProjectRename(null);
          }
        }}
        title="Переименование проекта"
        description={
          pendingProjectRename === null
            ? ''
            : `Новое название — «${pendingProjectRename.name}». Оно сразу заменит старое название во всех карточках проекта «${pendingProjectRename.project.name}».`
        }
        actionLabel="Переименовать"
        cancelLabel="Отмена"
        actionVariant="primary"
        isActionLoading={isRenamingProject}
        onAction={() => void confirmProjectRename()}
      />
    </>
  );
}

/** Props of the two reference sections. */
interface ReferenceDataSectionsProps {
  /** The loaded project and media-type lists. */
  lists: ReferenceDataLists;
  /** Opens the rename editor for one project. */
  onRenameProject: (project: ProjectSummary) => void;
  /** Opens the rename editor for one media type. */
  onRenameMediaType: (mediaType: MediaTypeSummary) => void;
  /** Opens the add editor for media types. */
  onAddMediaType: () => void;
}

/**
 * The two reference sections: the project list (rename only — creation
 * stays with intake) and the media-type list (add + rename, never
 * delete — решение #12).
 *
 * @param props The loaded lists and the row-action callbacks.
 * @returns The two headed sections with dense rows or empty states.
 */
function ReferenceDataSections({
  lists,
  onRenameProject,
  onRenameMediaType,
  onAddMediaType,
}: ReferenceDataSectionsProps) {
  return (
    <VStack gap={5}>
      <VStack gap={2}>
        <Heading level={2}>Проекты</Heading>
        {lists.projects.length === 0 ? (
          <EmptyState
            title="Проектов пока нет"
            description="Проекты создаются автоматически при поступлении с новым названием проекта — здесь их можно только переименовывать."
          />
        ) : (
          <List hasDividers>
            {lists.projects.map((project) => (
              <ListItem
                key={project.id}
                itemKey={project.id}
                label={project.name}
                description={formatReceiptCount(project.receiptsCount)}
                endContent={
                  <Button
                    label="Переименовать"
                    variant="secondary"
                    size="sm"
                    onClick={() => onRenameProject(project)}
                  />
                }
              />
            ))}
          </List>
        )}
      </VStack>
      <VStack gap={2}>
        <HStack gap={3} vAlign="center">
          <StackItem size="fill">
            <Heading level={2}>Типы носителей</Heading>
          </StackItem>
          <Button
            label="Добавить тип носителя"
            variant="secondary"
            size="sm"
            onClick={onAddMediaType}
          />
        </HStack>
        {lists.mediaTypes.length === 0 ? (
          <EmptyState
            title="Типов носителей пока нет"
            description="Добавьте первый тип носителя — например, «диск»."
          />
        ) : (
          <List hasDividers>
            {lists.mediaTypes.map((mediaType) => (
              <ListItem
                key={mediaType.id}
                itemKey={mediaType.id}
                label={mediaType.name}
                endContent={
                  <Button
                    label="Переименовать"
                    variant="secondary"
                    size="sm"
                    onClick={() => onRenameMediaType(mediaType)}
                  />
                }
              />
            ))}
          </List>
        )}
      </VStack>
    </VStack>
  );
}