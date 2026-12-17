/**
 * The data refresh seam of the mini app (issue #45, решение #5).
 *
 * After a successful save the summary and the lists must refresh
 * immediately. The screens own their fetching (tickets #41/#43 wire
 * GET /api/receipts and GET /api/projects); this bus is the signal they
 * subscribe to and the intake sheet emits through — a plain pub/sub with
 * no React involvement, so the emit is unit-testable without a DOM.
 *
 * A screen subscribes once on mount and refetches on every notification;
 * the unsubscribe function returned by subscribe must run on unmount so
 * a remounted screen never double-fetches.
 */

/** The bus screens signal through and the saving action emits on. */
export interface RefreshBus {
  /**
   * Registers a listener called on every emit.
   *
   * @param listener The refetch callback to run.
   * @returns A function that removes this listener (idempotent).
   */
  subscribe(listener: () => void): () => void;
  /** Notifies every current subscriber once. */
  emit(): void;
}

/**
 * Builds a refresh bus.
 *
 * @returns A fresh bus; several bus instances are independent.
 */
export function createRefreshBus(): RefreshBus {
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      // Set.delete is idempotent: a double unsubscribe stays consistent.
      return () => {
        listeners.delete(listener);
      };
    },
    emit(): void {
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

/**
 * The app-wide bus: one instance shared by the sheets that emit and the
 * screens that subscribe. A module-level instance keeps the wiring out
 * of every component tree (the frame has no data context yet).
 */
export const dataRefreshBus: RefreshBus = createRefreshBus();