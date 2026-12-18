import { describe, expect, it } from 'vitest';
import { normalizeSearchText } from './search-normalization.js';

/**
 * The search normalization of the registry search (ticket #42, stories
 * 8–9): the query and the searched texts (project name, именование)
 * meet in this one pure function, so its behavior is the search
 * contract and is pinned here.
 *
 * The documented decisions (ticket #42):
 * - trim leading/trailing whitespace;
 * - collapse every inner whitespace run (spaces, tabs, newlines,
 *   non-breaking spaces — \s in JavaScript) to a single space;
 * - lowercase with the locale-independent toLowerCase;
 * - map ё to е, so «ёлка» finds «елка» and vice versa (Russian
 *   writers use ё and е interchangeably; the server's project-name
 *   normalization for uniqueness does not need this, search does).
 */

describe('normalizeSearchText', () => {
  it('lowercases the text', () => {
    expect(normalizeSearchText('ПРОЕКТ')).toBe('проект');
  });

  it('trims leading and trailing whitespace', () => {
    expect(normalizeSearchText('  диск  ')).toBe('диск');
  });

  it('collapses inner whitespace runs to a single space', () => {
    expect(normalizeSearchText('проект   а    б')).toBe('проект а б');
  });

  it('collapses tabs, newlines, and non-breaking spaces', () => {
    expect(normalizeSearchText('проект\tа\nб\u00A0в')).toBe('проект а б в');
  });

  it('maps ё to е in both cases', () => {
    expect(normalizeSearchText('Ёлка')).toBe('елка');
    expect(normalizeSearchText('ЁЛКА')).toBe('елка');
  });

  it('applies every rule together', () => {
    expect(normalizeSearchText('  ЁЛКА   диск\tДеревня  ')).toBe('елка диск деревня');
  });

  it('normalizes an empty or whitespace-only text to the empty string', () => {
    expect(normalizeSearchText('')).toBe('');
    expect(normalizeSearchText('   \t\n  ')).toBe('');
  });
});