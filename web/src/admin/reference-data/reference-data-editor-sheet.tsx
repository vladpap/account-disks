import { useCallback, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { VStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  collectValidationFieldStatuses,
  type FieldStatuses,
} from '../../forms/form-data.js';
import type { MediaTypeSummary, ProjectSummary } from '../../api/types.js';
import { FormBottomSheet } from '../../forms/form-sheet.js';
import {
  messageForReferenceDataValidation,
} from './reference-data-errors.js';
import { referenceNameSchema } from './reference-data-schema.js';

/**
 * The name editor of the справочники screen (issue #54).
 *
 * One controlled sheet serves the screen's three editing actions —
 * rename a project, rename a media type, add a media type — because
 * they are the same form: one name field, the mirrored zod rule, one
 * «Сохранить» button. The screen owns what happens with the validated
 * name (a project rename first passes through the cascade-warning
 * dialog; the media-type actions save directly), so this sheet only
 * validates and reports.
 *
 * The sheet frame is the repo's shared FormBottomSheet (purpose
 * "form", fresh draft on every opening); the failure copy is the
 * screen's (reference-data-errors.ts). There is no delete action
 * anywhere — media types cannot be deleted (решение #12).
 */

/** The editing action the sheet opens for. */
export type ReferenceDataEditor =
  | { kind: 'renameProject'; project: ProjectSummary }
  | { kind: 'renameMediaType'; mediaType: MediaTypeSummary }
  | { kind: 'addMediaType' };

/** The inline field statuses of the editor form (one field: name). */
type EditorFieldStatuses = FieldStatuses<'name'>;

/** Props of the editor sheet. */
export interface ReferenceDataEditorSheetProps {
  /** The editing action to open for, null while the sheet is closed. */
  editor: ReferenceDataEditor | null;
  /** Closes the sheet (Escape, or after a successful save). */
  onClose: () => void;
  /**
   * Receives the validated, trimmed name. Returns a promise so the
   * submit button shows its loading state for the whole save; for a
   * project rename it only requests the cascade confirmation.
   */
  onSubmitName: (name: string) => Promise<void>;
  /** True while a save request is in flight. */
  isSubmitting: boolean;
  /** The Russian failure copy of the last failed save, null when none. */
  error: string | null;
}

/**
 * The controlled name-editor sheet of the справочники screen.
 *
 * @param props The open editor, the close callback, the validated-name
 *   callback, the submitting flag, and the failure copy.
 * @returns The bottom sheet with the name field and its submit button.
 */
export function ReferenceDataEditorSheet({
  editor,
  onClose,
  onSubmitName,
  isSubmitting,
  error,
}: ReferenceDataEditorSheetProps) {
  return (
    <FormBottomSheet
      isOpen={editor !== null}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onClose();
        }
      }}
      label={sheetLabelFor(editor)}
    >
      {editor !== null ? (
        <EditorForm
          editor={editor}
          onSubmitName={onSubmitName}
          isSubmitting={isSubmitting}
          error={error}
        />
      ) : null}
    </FormBottomSheet>
  );
}

/** Props of the editor form itself. */
interface EditorFormProps {
  /** The editing action the form was opened for. */
  editor: ReferenceDataEditor;
  /** The validated-name callback (see ReferenceDataEditorSheetProps). */
  onSubmitName: (name: string) => Promise<void>;
  /** True while a save request is in flight. */
  isSubmitting: boolean;
  /** The Russian failure copy of the last failed save, null when none. */
  error: string | null;
}

/**
 * The form content: the name field and the submit button.
 *
 * The draft starts fresh on every opening (FormBottomSheet remounts
 * its children with a new key): a rename pre-fills the current name,
 * the add action starts empty.
 *
 * @param props The editor, the callbacks, and the state flags.
 * @returns The heading, the failure banner, the field, and the button.
 */
function EditorForm({ editor, onSubmitName, isSubmitting, error }: EditorFormProps) {
  const [name, setName] = useState(initialNameFor(editor));
  const [fieldStatuses, setFieldStatuses] = useState<EditorFieldStatuses>({});

  /**
   * Validates the draft against the mirrored schema and reports the
   * validated name upward; a failed parse marks the name field.
   */
  const handleSubmit = useCallback(async (): Promise<void> => {
    const parseResult = referenceNameSchema.safeParse({ name });
    if (!parseResult.success) {
      const { fieldStatuses: nextStatuses } = collectValidationFieldStatuses(
        parseResult.error.issues,
        { name: 'name' },
        messageForReferenceDataValidation,
      );
      setFieldStatuses(nextStatuses);
      return;
    }
    setFieldStatuses({});
    await onSubmitName(parseResult.data.name);
  }, [name, onSubmitName]);

  return (
    <VStack gap={3}>
      <Heading level={2}>{headingFor(editor)}</Heading>
      <Text type="supporting">{guidanceFor(editor)}</Text>
      {error !== null ? <Banner status="error" title={error} /> : null}
      <TextInput
        label={inputLabelFor(editor)}
        isRequired
        value={name}
        onChange={setName}
        status={fieldStatuses.name}
        width="100%"
      />
      <Button
        label="Сохранить"
        variant="primary"
        width="100%"
        isDisabled={isSubmitting}
        clickAction={handleSubmit}
      />
    </VStack>
  );
}

/**
 * The Russian heading of the sheet for one editing action.
 *
 * @param editor The editing action.
 * @returns The heading text.
 */
function headingFor(editor: ReferenceDataEditor): string {
  switch (editor.kind) {
    case 'renameProject':
      return 'Переименование проекта';
    case 'renameMediaType':
      return 'Переименование типа носителя';
    case 'addMediaType':
      return 'Новый тип носителя';
  }
}

/**
 * The Russian guidance line under the heading.
 *
 * @param editor The editing action.
 * @returns The guidance text; the project rename warns about the
 *   cascade right here, before the confirmation dialog repeats it.
 */
function guidanceFor(editor: ReferenceDataEditor): string {
  switch (editor.kind) {
    case 'renameProject':
      return 'Новое название применится ко всем карточкам проекта сразу.';
    case 'renameMediaType':
      return 'Новое название применится ко всем карточкам этого типа носителя.';
    case 'addMediaType':
      return 'Типы носителей нельзя удалять — карточки ссылаются на них по идентификатору.';
  }
}

/**
 * The Russian label of the name field for one editing action.
 *
 * @param editor The editing action.
 * @returns The field label text.
 */
function inputLabelFor(editor: ReferenceDataEditor): string {
  return editor.kind === 'renameProject' ? 'Название проекта' : 'Название типа носителя';
}

/**
 * The initial draft of the name field: the current name for a rename,
 * empty for the add action.
 *
 * @param editor The editing action.
 * @returns The initial name value.
 */
function initialNameFor(editor: ReferenceDataEditor): string {
  switch (editor.kind) {
    case 'renameProject':
      return editor.project.name;
    case 'renameMediaType':
      return editor.mediaType.name;
    case 'addMediaType':
      return '';
  }
}

/**
 * The accessible label of the sheet for one editing action.
 *
 * @param editor The editing action, null while the sheet is closed.
 * @returns The sheet label text.
 */
function sheetLabelFor(editor: ReferenceDataEditor | null): string {
  return editor === null ? 'Редактирование справочника' : headingFor(editor);
}