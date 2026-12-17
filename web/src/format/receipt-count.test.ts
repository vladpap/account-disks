import { describe, expect, it } from 'vitest';
import { formatReceiptCount } from './receipt-count.js';

/**
 * Project rows show each project's receipt count («число поступлений»,
 * ticket #41). The count is a Russian noun phrase, so the word must
 * agree with the number — the expected forms below are the standard
 * Russian plural rules applied to «поступление», taken from the
 * language itself, not from the implementation.
 *
 * Note the ticket's pinned summary line is NOT routed through this
 * function: decision #5 fixes «В наличии: N поступлений · M проектов»
 * verbatim, plural forms included (see main-screen.tsx).
 */

describe('formatReceiptCount', () => {
  it('uses the singular form for numbers ending in 1, except 11', () => {
    expect(formatReceiptCount(1)).toBe('1 поступление');
    expect(formatReceiptCount(21)).toBe('21 поступление');
    expect(formatReceiptCount(101)).toBe('101 поступление');
    expect(formatReceiptCount(1001)).toBe('1001 поступление');
  });

  it('uses the paucal form for numbers ending in 2–4, except 12–14', () => {
    expect(formatReceiptCount(2)).toBe('2 поступления');
    expect(formatReceiptCount(3)).toBe('3 поступления');
    expect(formatReceiptCount(4)).toBe('4 поступления');
    expect(formatReceiptCount(22)).toBe('22 поступления');
    expect(formatReceiptCount(104)).toBe('104 поступления');
  });

  it('uses the plural form for every other count, including 0', () => {
    expect(formatReceiptCount(0)).toBe('0 поступлений');
    expect(formatReceiptCount(5)).toBe('5 поступлений');
    expect(formatReceiptCount(11)).toBe('11 поступлений'); // ends in 1 but is the 11 exception
    expect(formatReceiptCount(12)).toBe('12 поступлений');
    expect(formatReceiptCount(14)).toBe('14 поступлений');
    expect(formatReceiptCount(25)).toBe('25 поступлений');
    expect(formatReceiptCount(111)).toBe('111 поступлений');
    expect(formatReceiptCount(112)).toBe('112 поступлений');
    expect(formatReceiptCount(1.9)).toBe('1.9 поступлений'); // not a whole number: plural form
  });
});