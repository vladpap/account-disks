/**
 * The admin navigation registry (issue #48, spec #20).
 *
 * The single central contract for the CRM screens: the nav list of the
 * admin landing renders straight from ADMIN_NAV_ITEMS, and the screen
 * tickets (#49–#57) extend the list additively — one entry per screen,
 * in display order. The route registration itself lives in
 * admin-section.tsx (and app-shell.tsx for the section root); this
 * module holds no React and no routing, so the contract stays
 * unit-testable (admin-nav.test.ts).
 *
 * Scope of the entries: one per planned CRM SCREEN (the ticket's list).
 * Detail routes that are not screens of their own — the card screen
 * under /admin/receipts/:receiptId and its edit/photo actions — are
 * registered by their own tickets and are deliberately NOT nav entries.
 */

/**
 * The section root the app shell registers the admin routes under.
 * The server serves the SPA with history fallback, so /admin/... deep
 * links reach the shell (server/src/spa/static-serving.ts).
 */
export const ADMIN_SECTION_ROOT_PATH = '/admin';

/** One CRM screen of the admin navigation. */
export interface AdminNavItem {
  /** Absolute route path of the screen, under ADMIN_SECTION_ROOT_PATH. */
  readonly path: string;
  /** The Russian screen title (GLOSSARY.md terminology). */
  readonly label: string;
  /** The one-line description shown under the label in the nav row. */
  readonly description: string;
}

/**
 * The CRM screens, in display order (ticket #48): the registry, the
 * global journal, the reference data, the administrators, and the
 * system status. Every entry's screen is registered in
 * admin-section.tsx (tickets #49–#57, with the card detail route of
 * #50); the section landing renders one row per entry.
 */
export const ADMIN_NAV_ITEMS: ReadonlyArray<AdminNavItem> = [
  {
    path: '/admin/receipts',
    label: 'Реестр карточек',
    description: 'Все карточки, включая удалённые',
  },
  {
    path: '/admin/journal',
    label: 'Журнал изменений',
    description: 'История действий по всем карточкам',
  },
  {
    path: '/admin/reference-data',
    label: 'Справочники',
    description: 'Проекты и типы носителей',
  },
  {
    path: '/admin/administrators',
    label: 'Администраторы',
    description: 'Выдача и отзыв прав',
  },
  {
    path: '/admin/system-status',
    label: 'Системный статус',
    description: 'Дата бэкапа и статусы уведомлений',
  },
];