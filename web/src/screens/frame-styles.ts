import type { CSSProperties } from 'react';

/**
 * Shared frame styles of the mini app screens (issue #40).
 *
 * They carry the incident-console template's content column: the
 * content stack fills its region and the rows area scrolls inside it.
 * Values are design tokens only (var(--spacing-*), var(--color-*)) —
 * no raw hex or px, per the Astryx rules. The one documented exception
 * is fullViewportHeight below: the auth screens need a viewport-unit
 * height that no design token expresses.
 */

/**
 * Documented exception: the full dynamic viewport height of the auth
 * screens (issue #40). No design token expresses a viewport height,
 * and the auth states must hold their centered position while the
 * Telegram webview's keyboard or toolbars resize the page — dvh
 * (dynamic viewport height) tracks the visible viewport as they
 * resize, which the token scale and plain percentages cannot do. The
 * Astryx stack height prop carries it (a string passes through
 * unchanged), so the auth screens pass this constant as their height.
 */
export const fullViewportHeight = '100dvh';

export const screenFrameStyles: Record<string, CSSProperties> = {
  /** The content stack fills the LayoutContent region. */
  contentFill: {
    height: '100%',
    minHeight: 0,
  },
  /** The search row keeps the template's padding around the field. */
  searchRow: {
    padding: 'var(--spacing-3)',
  },
  /**
   * The date-filter row (ticket #42) sits directly below the search
   * row, so it takes no top padding of its own; the search row's
   * bottom padding already separates the two.
   */
  filterRow: {
    padding: '0 var(--spacing-3) var(--spacing-3)',
  },
  /** The rows area takes the remaining height and scrolls. */
  rows: {
    overflowY: 'auto',
    minHeight: 0,
  },
  /** A padded container inside the rows area (loading skeletons, error banner). */
  paddedRegion: {
    padding: 'var(--spacing-3)',
  },
};