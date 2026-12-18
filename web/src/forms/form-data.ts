import type { ShowToastFn } from '@astryxdesign/core/Toast';
import { ApiError } from '../api/api-client.js';
import type { MediaTypeSummary, ProjectSummary } from '../api/types.js';
import { dataRefreshBus } from '../data/refresh-bus.js';

/**
 * The shared data pieces of the form sheets (spec #19).
 *
 * The intake, own-media, and handover sheets repeat the same save
 * ritual and the same inline-validation mechanics; this module owns
 * those pieces once — the shared copy constants, the field-status
 * types, the zod-issue cascade, the reference-list option builders,
 * and the save confirmation — so each sheet keeps only its field set,
 * its endpoint, and its failure copy (see api/failure-copy.ts).
 */

/** The confirmation toast body (story 27): the save only, never chat. */
export const SAVED_TOAST_BODY = 'Запись сохранена';

/** The data-loading failure banner title. */
export const REFERENCE_DATA_FAILURE_TITLE = 'Не удалось загрузить данные формы';

/** A single field's inline error state (Astryx status shape). */
export interface FieldStatus {
  type: 'error';
  message: string;
}

/** The inline error states of one form render, keyed by field name. */
export type FieldStatuses<FieldName extends string> = Partial<Record<FieldName, FieldStatus>>;

/** The reference lists the form sheets need before they can be filled. */
export interface ReferenceData {
  mediaTypes: MediaTypeSummary[];
  projects: ProjectSummary[];
}

/** The selector option shape the form selects consume. */
export interface SelectorOption {
  value: string;
  label: string;
}

/**
 * Builds the Russian message of one server rule for a form's failure
 * mapping. The photo and form rule checks reuse the failure copy by
 * feeding the mapping a synthetic ApiError — the same text the server
 * answer would produce, shown before the request goes out.
 *
 * @param mapFailureToMessage The form's failure mapping (story 25).
 * @param status The HTTP status the server would answer with.
 * @param code The machine code of the rule.
 * @returns The human Russian message for the rule.
 */
export function serverRuleMessage(
  mapFailureToMessage: (failure: unknown) => string,
  status: number,
  code: string,
): string {
  return mapFailureToMessage(new ApiError(status, code, ''));
}

/**
 * Confirms a successful save the way every form sheet does (решение #5):
 * the «Запись сохранена» toast, an immediate dataRefreshBus emit so the
 * summary and lists refetch, and the callback that closes the sheet.
 * It never promises chat delivery — the outbox is async and its
 * delivery is not tracked (решение #18).
 *
 * @param showToast The toast function from useToast.
 * @param onSaved The save callback (closes the sheet).
 */
export function confirmSuccessfulSave(showToast: ShowToastFn, onSaved: () => void): void {
  showToast({ body: SAVED_TOAST_BODY, type: 'info' });
  dataRefreshBus.emit();
  onSaved();
}

/**
 * Turns client-side zod issues into inline field statuses and, when a
 * rule has no field path (the empty path), into one form-level message.
 *
 * Known paths land on the field the form names for them; unknown paths
 * are skipped because the form has no field to mark. Several issues
 * collect into one statuses object; the last form-level issue wins, as
 * before the extraction.
 *
 * @param issues The zod issues of the failed parse.
 * @param fieldKeyByValidationPath Maps a validation path to the form's
 *   field name.
 * @param messageForPath Maps a validation path to its Russian wording
 *   (the form's error module owns the wording).
 * @returns The inline statuses and the form-level message (null when no
 *   issue carried the empty path).
 */
export function collectValidationFieldStatuses<FieldName extends string>(
  issues: readonly { path: readonly unknown[] }[],
  fieldKeyByValidationPath: Readonly<Record<string, FieldName>>,
  messageForPath: (path: string) => string,
): { fieldStatuses: FieldStatuses<FieldName>; formLevelMessage: string | null } {
  const fieldStatuses: FieldStatuses<FieldName> = {};
  let formLevelMessage: string | null = null;
  for (const issue of issues) {
    const rawPath = issue.path[0];
    const path = typeof rawPath === 'string' ? rawPath : '';
    if (path === '') {
      formLevelMessage = messageForPath('');
      continue;
    }
    const field = fieldKeyByValidationPath[path];
    if (field !== undefined) {
      fieldStatuses[field] = { type: 'error', message: messageForPath(path) };
    }
  }
  return { fieldStatuses, formLevelMessage };
}

/**
 * Builds the media-type select options from the loaded справочник.
 *
 * @param referenceData The loaded reference lists, null while loading.
 * @returns The options, empty while the lists are absent.
 */
export function mediaTypeSelectorOptions(referenceData: ReferenceData | null): SelectorOption[] {
  return (referenceData?.mediaTypes ?? []).map((mediaType) => ({
    value: String(mediaType.id),
    label: mediaType.name,
  }));
}

/**
 * Builds the project select options from the loaded project list.
 *
 * @param referenceData The loaded reference lists, null while loading.
 * @param additionalOption An extra option appended after the projects
 *   (the intake form's inline «Новый проект…» creation, story 18);
 *   omitted for forms that pick existing projects only.
 * @returns The options, empty while the lists are absent.
 */
export function projectSelectorOptions(
  referenceData: ReferenceData | null,
  additionalOption?: SelectorOption,
): SelectorOption[] {
  const projectOptions = (referenceData?.projects ?? []).map((project) => ({
    value: String(project.id),
    label: project.name,
  }));
  return additionalOption !== undefined ? [...projectOptions, additionalOption] : projectOptions;
}