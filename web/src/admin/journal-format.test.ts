import { describe, expect, it } from 'vitest';
import type { ChangeLogEntry } from '../api/types.js';
import {
  buildChangeLogEntryView,
  buildReferenceNameMaps,
  formatChangeLogAction,
  formatChangeLogField,
  type ChangeLogReferenceNames,
} from './journal-format.js';

/**
 * The pure formatting seam of the change journal (issue #53, spec #20,
 * glossary: «журнал изменений»): the global journal screen and the card
 * screen's history (ticket #50) render the same entry shape through the
 * reusable renderer, and this module is where every display decision
 * lives — the Russian action and field labels (GLOSSARY.md terminology:
 * «Именование», «Заметка поступления», «Заметка отдачи», never
 * «лог»/«аудит»), and the «было → стало» line of an edit with the
 * справочник names joined in. The entry's UTC instant rides through
 * formatInstantForAdminDisplay (format/instant-display.ts), the admin
 * screens' single instant formatter, which pins its own display
 * contract in its own tests. The tests below also pin
 * buildReferenceNameMaps — the single construction seam of the
 * справочник id→name maps the journal, card, and registry screens
 * join with.
 *
 * The expected strings below are literals written from the spec and the
 * glossary, not recomputed from the implementation: a test run in any
 * time zone must still pin the Europe/Moscow display of a known UTC
 * instant.
 */

/** Builds a journal entry with the given fields overridden. */
function entryWith(overrides: Partial<ChangeLogEntry>): ChangeLogEntry {
  return {
    id: 1,
    receiptId: 10,
    timestamp: '2026-12-18T00:45:00.000Z',
    authorId: 42,
    authorName: 'Иван Петров (@ivan)',
    action: 'created',
    field: null,
    oldValue: null,
    newValue: null,
    ...overrides,
  };
}

/** Empty справочник joins; the raw values stand in for names. */
const NO_REFERENCE_NAMES: ChangeLogReferenceNames = {
  mediaTypeNameById: new Map(),
  projectNameById: new Map(),
};

/** The справочник joins the tests resolve names with. */
const REFERENCE_NAMES: ChangeLogReferenceNames = {
  mediaTypeNameById: new Map([
    [1, 'диск'],
    [2, 'LTO-кассета'],
  ]),
  projectNameById: new Map([
    [7, 'Проект А'],
    [8, 'Проект Б'],
  ]),
};

describe('formatChangeLogAction', () => {
  it('labels every journal action with GLOSSARY terminology', () => {
    expect(formatChangeLogAction('created')).toBe('Создана карточка');
    expect(formatChangeLogAction('handed_over')).toBe('Отдана заказчику');
    expect(formatChangeLogAction('edited')).toBe('Исправление');
    expect(formatChangeLogAction('deleted')).toBe('Удалена');
    expect(formatChangeLogAction('restored')).toBe('Восстановлена');
    expect(formatChangeLogAction('photo_replaced')).toBe('Заменено фото');
  });

  it('rejects an action outside the server schema union', () => {
    expect(() => formatChangeLogAction('destroyed' as ChangeLogEntry['action'])).toThrow(RangeError);
  });
});

describe('formatChangeLogField', () => {
  it('labels every editable card field with GLOSSARY terminology', () => {
    expect(formatChangeLogField('mediaTypeId')).toBe('Тип носителя');
    expect(formatChangeLogField('quantity')).toBe('Количество');
    expect(formatChangeLogField('projectId')).toBe('Проект');
    expect(formatChangeLogField('naming')).toBe('Именование');
    expect(formatChangeLogField('intakeDate')).toBe('Дата поступления');
    expect(formatChangeLogField('handoverDate')).toBe('Дата отдачи');
    expect(formatChangeLogField('intakeNote')).toBe('Заметка поступления');
    expect(formatChangeLogField('handoverNote')).toBe('Заметка отдачи');
  });

  it('rejects a field outside the editable set', () => {
    expect(() => formatChangeLogField('kind')).toThrow(RangeError);
    expect(() => formatChangeLogField('photo')).toThrow(RangeError);
  });
});

describe('buildChangeLogEntryView', () => {
  it('builds the lifecycle entry: action line, author and time, no value change', () => {
    const view = buildChangeLogEntryView(entryWith({}), NO_REFERENCE_NAMES);

    expect(view).toEqual({
      actionLine: 'Создана карточка',
      metaLine: 'автор: Иван Петров (@ivan) · 18.12.2026 03:45',
      changeLine: null,
    });
  });

  it('builds the edited entry with «было → стало» values', () => {
    const view = buildChangeLogEntryView(
      entryWith({
        action: 'edited',
        field: 'quantity',
        oldValue: '3',
        newValue: '5',
      }),
      NO_REFERENCE_NAMES,
    );

    expect(view.actionLine).toBe('Исправление: Количество');
    expect(view.changeLine).toBe('Было: 3 → Стало: 5');
  });

  it('shows an emptied field as a dash, never as null', () => {
    const view = buildChangeLogEntryView(
      entryWith({
        action: 'edited',
        field: 'naming',
        oldValue: 'старое именование',
        newValue: null,
      }),
      NO_REFERENCE_NAMES,
    );

    expect(view.changeLine).toBe('Было: старое именование → Стало: —');
  });

  it('resolves media type ids through the справочник join', () => {
    const withNames = buildChangeLogEntryView(
      entryWith({ action: 'edited', field: 'mediaTypeId', oldValue: '1', newValue: '2' }),
      REFERENCE_NAMES,
    );
    expect(withNames.changeLine).toBe('Было: диск → Стало: LTO-кассета');

    // Without the join (or when the id is missing from it) the raw value
    // stands in rather than crashing the row.
    const withoutNames = buildChangeLogEntryView(
      entryWith({ action: 'edited', field: 'mediaTypeId', oldValue: '1', newValue: '2' }),
      NO_REFERENCE_NAMES,
    );
    expect(withoutNames.changeLine).toBe('Было: 1 → Стало: 2');
  });

  it('resolves project ids through the справочник join', () => {
    const view = buildChangeLogEntryView(
      entryWith({ action: 'edited', field: 'projectId', oldValue: '7', newValue: '8' }),
      REFERENCE_NAMES,
    );

    expect(view.changeLine).toBe('Было: Проект А → Стало: Проект Б');
  });

  it('leaves a photo replacement without a value line: uuid paths are noise', () => {
    const view = buildChangeLogEntryView(
      entryWith({
        action: 'photo_replaced',
        field: 'photo',
        oldValue: 'photos/2026-12/old.jpg',
        newValue: 'photos/2026-12/new.png',
      }),
      NO_REFERENCE_NAMES,
    );

    expect(view.actionLine).toBe('Заменено фото');
    expect(view.changeLine).toBeNull();
  });

  it('rejects an edited entry whose field is outside the editable set', () => {
    expect(() =>
      buildChangeLogEntryView(
        entryWith({ action: 'edited', field: 'kind', oldValue: 'intake', newValue: 'own_media' }),
        NO_REFERENCE_NAMES,
      ),
    ).toThrow(RangeError);
  });

  it('rejects an entry whose timestamp is not a UTC instant', () => {
    expect(() =>
      buildChangeLogEntryView(entryWith({ timestamp: 'вчера' }), NO_REFERENCE_NAMES),
    ).toThrow(RangeError);
  });
});

describe('buildReferenceNameMaps', () => {
  it('maps both справочник lists to their id→name maps', () => {
    const referenceNames = buildReferenceNameMaps(
      [
        { id: 1, name: 'диск' },
        { id: 2, name: 'LTO-кассета' },
      ],
      [{ id: 7, name: 'Проект А', receiptsCount: 3, photoPath: null }],
    );

    expect(referenceNames.mediaTypeNameById.get(1)).toBe('диск');
    expect(referenceNames.mediaTypeNameById.get(2)).toBe('LTO-кассета');
    expect(referenceNames.projectNameById.get(7)).toBe('Проект А');
    // An id missing from a list is a lookup miss, never a crash: the
    // display falls back to the raw stored value.
    expect(referenceNames.mediaTypeNameById.get(99)).toBeUndefined();
    expect(referenceNames.projectNameById.get(99)).toBeUndefined();
  });

  it('yields empty maps for empty lists', () => {
    const referenceNames = buildReferenceNameMaps([], []);

    expect(referenceNames.mediaTypeNameById.size).toBe(0);
    expect(referenceNames.projectNameById.size).toBe(0);
  });
});