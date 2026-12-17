import { describe, expect, it } from 'vitest';
import { normalizeProjectName } from '../src/domain/project-names.js';

/**
 * Project name normalization (issue #24, decision #7): lowercase, trim, and
 * collapse internal whitespace runs into a single space. The normalized
 * form is what the uniqueness check compares, so «Альфа», «  альфа  » and
 * «А ль фа» style variants must collapse to one string.
 */
describe('normalizeProjectName', () => {
  it('lowercases the name', () => {
    expect(normalizeProjectName('Баллада')).toBe('баллада');
  });

  it('trims leading and trailing whitespace', () => {
    expect(normalizeProjectName('  Альфа  ')).toBe('альфа');
  });

  it('collapses internal whitespace runs into a single space', () => {
    expect(normalizeProjectName('А   льфа\t\nПроект')).toBe('а льфа проект');
  });

  it('applies all three rules in one name', () => {
    expect(normalizeProjectName('  Nika   Digital\nFilms  ')).toBe('nika digital films');
  });

  it('leaves an already normalized name unchanged', () => {
    expect(normalizeProjectName('ника диджитал')).toBe('ника диджитал');
  });

  it('normalizes to the empty string when nothing but whitespace remains', () => {
    expect(normalizeProjectName('   \t \n ')).toBe('');
  });
});