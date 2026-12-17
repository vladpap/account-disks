import { describe, expect, it } from 'vitest';
import { formatMatchedNamings } from './matched-namings.js';

/**
 * The story-9 presentation of the registry search (ticket #42): when a
 * receipt matches by именование, the project row says which именование
 * was found («Найдено: …», the prototype's answer to story 9). This
 * pure function owns that phrasing — including the cap that keeps a
 * long match list from blowing up the row — so the screen only wires
 * data in and text out.
 */

describe('formatMatchedNamings', () => {
  it('formats an empty match list as the empty string', () => {
    // The caller guards on the list; the function stays total anyway.
    expect(formatMatchedNamings([])).toBe('');
  });

  it('formats a single match', () => {
    expect(formatMatchedNamings(['Диск 1'])).toBe('Найдено: Диск 1');
  });

  it('joins several matches with the app separator', () => {
    expect(formatMatchedNamings(['Диск 1', 'Диск 2'])).toBe('Найдено: Диск 1 · Диск 2');
  });

  it('caps the list at three matches and counts the rest', () => {
    expect(formatMatchedNamings(['А', 'Б', 'В', 'Г'])).toBe('Найдено: А · Б · В и ещё 1');
    expect(formatMatchedNamings(['А', 'Б', 'В', 'Г', 'Д', 'Е'])).toBe(
      'Найдено: А · Б · В и ещё 3',
    );
  });
});