/**
 * Display formatting of change-journal entries (issue #53, spec #20,
 * glossary: «журнал изменений»).
 *
 * The global journal screen and the card screen's history (ticket #50)
 * render the same entry shape through the reusable renderer
 * (journal-entry.tsx); this module is where every display decision of
 * those rows lives, so the wording stays a pure, unit-tested seam:
 *
 * - the UTC instant is shown in the product's business zone
 *   (Europe/Moscow — the same zone the server stamps business dates
 *   in, docs/data-model.md). Unlike business dates, a journal
 *   timestamp is an instant, not a calendar date, so re-zoning it for
 *   display is the honest presentation: the administrator reads the
 *   moment in their own clock;
 * - the action and field labels use GLOSSARY.md terminology verbatim
 *   («Именование», «Заметка поступления», «Заметка отдачи»; «Отдача»,
 *   never «продажа»; never «лог»/«аудит»);
 * - an edit's «было → стало» line resolves media type and project ids
 *   through the справочник names the screen loaded, falling back to the
 *   raw stored value when a name is missing.
 *
 * Values outside the server's contracts (an unknown action or field, a
 * timestamp that is not a UTC instant) are contract breaches the server
 * cannot produce; surfacing them as exceptions is more honest than
 * silently rendering broken rows (the same stance as
 * formatBusinessDate).
 */

import type { ChangeLogAction, ChangeLogEntry } from '../api/types.js';

/**
 * The time zone the journal timestamps display in: the product's
 * business zone (Europe/Moscow year-round, no DST), the zone the
 * server stamps business dates in.
 */
const JOURNAL_DISPLAY_TIME_ZONE = 'Europe/Moscow';

/** The stand-in for a field value that is null (a field was emptied). */
const EMPTY_FIELD_DISPLAY = '—';

/**
 * The Russian label of every journal action. The union is the server
 * schema's (server/src/db/schema.ts change_log CHECK); the record is
 * keyed by string so a value outside the union is a lookup miss, not a
 * silent pass.
 */
const CHANGE_LOG_ACTION_LABELS: Record<string, string> = {
  created: 'Создана карточка',
  handed_over: 'Отдана заказчику',
  edited: 'Исправление',
  deleted: 'Удалена',
  restored: 'Восстановлена',
  photo_replaced: 'Заменено фото',
};

/**
 * The Russian label of every field an 'edited' entry can carry — the
 * server's editable subset (domain/receipts.ts EditableReceiptColumn).
 * The 'photo' field of a photo_replaced entry is deliberately absent:
 * photo replacements render without a field line (uuid paths are noise
 * on the row).
 */
const EDITABLE_FIELD_LABELS: Record<string, string> = {
  mediaTypeId: 'Тип носителя',
  quantity: 'Количество',
  projectId: 'Проект',
  naming: 'Именование',
  intakeDate: 'Дата поступления',
  handoverDate: 'Дата отдачи',
  intakeNote: 'Заметка поступления',
  handoverNote: 'Заметка отдачи',
};

/**
 * Formats one journal timestamp for display.
 *
 * The stored value is a UTC ISO 8601 instant; the display is its
 * 'DD.MM.YYYY HH:MM' form in the Europe/Moscow business zone (minute
 * precision — the journal is a history, and same-minute entries keep
 * their order from the server).
 *
 * @param timestamp The UTC ISO 8601 timestamp from the server.
 * @returns The display string, e.g. '18.12.2026 03:45'.
 * @throws RangeError When the value is not a parseable date — a server
 *   contract breach.
 */
export function formatChangeLogTimestamp(timestamp: string): string {
  const instant = new Date(timestamp);
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError(`Not a UTC ISO 8601 timestamp: ${timestamp}`);
  }
  const parts = new Intl.DateTimeFormat('ru-RU', {
    timeZone: JOURNAL_DISPLAY_TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const partByType = new Map(parts.map((part) => [part.type, part.value]));
  const day = partByType.get('day');
  const month = partByType.get('month');
  const year = partByType.get('year');
  const hour = partByType.get('hour');
  const minute = partByType.get('minute');
  if (
    day === undefined ||
    month === undefined ||
    year === undefined ||
    hour === undefined ||
    minute === undefined
  ) {
    // Unreachable with a fixed locale and options; typed total anyway.
    throw new Error(`Intl produced no display parts for the timestamp ${timestamp}`);
  }
  return `${day}.${month}.${year} ${hour}:${minute}`;
}

/**
 * Returns the Russian label of one journal action.
 *
 * @param action The action from the server entry.
 * @returns The label shown on the row's action line.
 * @throws RangeError When the action is outside the server schema union.
 */
export function formatChangeLogAction(action: ChangeLogAction): string {
  const label = CHANGE_LOG_ACTION_LABELS[action];
  if (label === undefined) {
    throw new RangeError(`Not a change-log action: ${action}`);
  }
  return label;
}

/**
 * Returns the Russian label of one editable card field.
 *
 * @param field The field name from an 'edited' entry.
 * @returns The GLOSSARY term shown on the row's action line.
 * @throws RangeError When the field is outside the editable subset.
 */
export function formatChangeLogField(field: string): string {
  const label = EDITABLE_FIELD_LABELS[field];
  if (label === undefined) {
    throw new RangeError(`Not an editable change-log field: ${field}`);
  }
  return label;
}

/**
 * The справочник names the «было → стало» line joins with: the media
 * type and project lists the screen loaded next to the journal, mapped
 * id → name. An id missing from a map falls back to the raw stored
 * value rather than crashing the row.
 */
export interface ChangeLogReferenceNames {
  /** Media type name by id (GET /api/media-types). */
  readonly mediaTypeNameById: ReadonlyMap<number, string>;
  /** Project name by id (GET /api/projects). */
  readonly projectNameById: ReadonlyMap<number, string>;
}

/** The display lines of one journal entry row. */
export interface ChangeLogEntryView {
  /**
   * The action line: «Создана карточка», «Исправление: Количество», …
   * — the action label, plus the field label for edits.
   */
  readonly actionLine: string;
  /** The meta line: «автор: <имя> · 18.12.2026 03:45». */
  readonly metaLine: string;
  /**
   * The «было → стало» line of an edit, with справочник names resolved
   * and nulls shown as «—»; null for every action that is not an edit.
   */
  readonly changeLine: string | null;
}

/**
 * Resolves one stored «было»/«стало» value for display.
 *
 * @param field The edited field name; media type and project ids join
 *   with the справочник names.
 * @param value The stored value as text; null means the field was
 *   emptied.
 * @param referenceNames The справочник joins the screen loaded.
 * @returns The display value; «—» for null, the справочник name when
 *   the field is an id with a known name, the raw value otherwise.
 */
function displayValueOf(
  field: string,
  value: string | null,
  referenceNames: ChangeLogReferenceNames,
): string {
  if (value === null) {
    return EMPTY_FIELD_DISPLAY;
  }
  if (field === 'mediaTypeId') {
    return referenceNames.mediaTypeNameById.get(Number(value)) ?? value;
  }
  if (field === 'projectId') {
    return referenceNames.projectNameById.get(Number(value)) ?? value;
  }
  return value;
}

/**
 * Builds the display lines of one journal entry.
 *
 * The single pure seam both the global journal screen (issue #53) and
 * the card screen's history (ticket #50) route their entries through:
 * the entry shape is the same on both sources, so the wording lives
 * here once.
 *
 * @param entry The entry from GET /api/change-log or
 *   GET /api/receipts/:id/log (both carry authorName, issue #53).
 * @param referenceNames The справочник names for the «было → стало»
 *   joins; empty maps leave the raw stored values in place.
 * @returns The action line, the meta line, and the value-change line
 *   (null unless the entry is an edit).
 * @throws RangeError When the entry breaches a server contract: an
 *   unknown action, an edit without an editable field, or a timestamp
 *   that is not a UTC instant.
 */
export function buildChangeLogEntryView(
  entry: ChangeLogEntry,
  referenceNames: ChangeLogReferenceNames,
): ChangeLogEntryView {
  const actionLabel = formatChangeLogAction(entry.action);
  const actionLine =
    entry.action === 'edited' ? `${actionLabel}: ${editedFieldLabel(entry)}` : actionLabel;

  return {
    actionLine,
    metaLine: `автор: ${entry.authorName} · ${formatChangeLogTimestamp(entry.timestamp)}`,
    changeLine:
      entry.action === 'edited'
        ? `Было: ${displayValueOf(editedField(entry), entry.oldValue, referenceNames)} → ` +
          `Стало: ${displayValueOf(editedField(entry), entry.newValue, referenceNames)}`
        : null,
  };
}

/**
 * Returns the field name of an 'edited' entry.
 *
 * @param entry The entry to read.
 * @returns The field name.
 * @throws RangeError When an edit carries no field — a server contract
 *   breach (the write side always stamps one per changed field).
 */
function editedField(entry: ChangeLogEntry): string {
  if (entry.field === null) {
    throw new RangeError(`Change-log entry ${entry.id} is an edit without a field`);
  }
  return entry.field;
}

/**
 * Returns the label of the field an 'edited' entry carries.
 *
 * @param entry The entry to read.
 * @returns The GLOSSARY field label.
 * @throws RangeError When the entry is not an edit, carries no field,
 *   or its field is outside the editable subset.
 */
function editedFieldLabel(entry: ChangeLogEntry): string {
  return formatChangeLogField(editedField(entry));
}