import { describe, expect, it } from 'vitest';
import { ADMIN_NAV_ITEMS, ADMIN_SECTION_ROOT_PATH } from './admin-nav.js';

/**
 * The admin navigation registry (issue #48, spec #20) is the single
 * central contract the CRM screen tickets (#49–#57) extend
 * additively. These tests pin the contract from the ticket itself:
 *
 * - the five planned screens with their fixed Russian labels
 *   («Реестр карточек», «Журнал изменений», «Справочники»,
 *   «Администраторы», «Системный статус» — GLOSSARY.md terminology,
 *   never «лог» or «аудит»);
 * - every screen has a unique route under the /admin section root
 *   (the app shell registers the section at that root);
 * - every screen carries a one-line description for the nav row.
 *
 * When a later ticket adds a screen, it adds a registry entry; these
 * tests then grow with it (the label list is the ticket's list).
 */
describe('ADMIN_NAV_ITEMS', () => {
  it('lists exactly the planned CRM screens with their glossary labels', () => {
    expect(ADMIN_NAV_ITEMS.map((item) => item.label)).toEqual([
      'Реестр карточек',
      'Журнал изменений',
      'Справочники',
      'Администраторы',
      'Системный статус',
    ]);
  });

  it('gives every screen a unique route under the section root', () => {
    const paths = ADMIN_NAV_ITEMS.map((item) => item.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) {
      expect(path.startsWith(`${ADMIN_SECTION_ROOT_PATH}/`)).toBe(true);
    }
  });

  it('gives every screen a non-empty description for the nav row', () => {
    for (const item of ADMIN_NAV_ITEMS) {
      expect(item.description.length).toBeGreaterThan(0);
    }
  });
});

describe('ADMIN_SECTION_ROOT_PATH', () => {
  it('is the /admin root the app shell registers the section at', () => {
    expect(ADMIN_SECTION_ROOT_PATH).toBe('/admin');
  });
});