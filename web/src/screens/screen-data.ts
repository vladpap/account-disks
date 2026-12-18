import { useCallback, useEffect, useState } from 'react';
import { dataRefreshBus } from '../data/refresh-bus.js';

/**
 * The data lifecycle shared by the main and project screens
 * (spec #19).
 *
 * Both screens follow one contract: a load effect guarded against stale
 * results (isEffectCurrent), a loading/ready/failed state union, and a
 * dataRefreshBus subscription that refetches the screen on every save
 * (решение #5). This hook owns that lifecycle once; the screens supply
 * their own loader.
 */

/** The screen's data lifecycle: loading, ready with payloads, or failed. */
export type ScreenDataState<T> =
  | { kind: 'loading' }
  | { kind: 'ready'; data: T }
  | { kind: 'failed' };

/** The load state and the retry action a screen renders from. */
export interface ScreenDataController<T> {
  /** The current lifecycle state. */
  state: ScreenDataState<T>;
  /** Re-runs the load: the retry path of the error banner. */
  retry: () => void;
}

/**
 * Loads the screen data, refetches on every refresh-bus notification,
 * and exposes the retry action.
 *
 * The load effect sets the loading state first and guards every answer
 * with isEffectCurrent, so a result that arrives after a newer attempt
 * or an unmount is dropped. The bus subscription unsubscribes on
 * unmount, so a remounted screen never double-fetches (the bus
 * contract in refresh-bus.ts).
 *
 * @param loadScreenData The loader; its identity must change exactly
 *   when the screen's fetch inputs change (build it with useCallback).
 * @param enabled False suspends the load effect (the project screen's
 *   invalid route parameter); the state stays loading and no request
 *   goes out, matching the screens' redirect-before-fetch behavior.
 * @returns The lifecycle state and the retry action.
 */
export function useScreenData<T>(
  loadScreenData: () => Promise<T>,
  enabled = true,
): ScreenDataController<T> {
  const [state, setState] = useState<ScreenDataState<T>>({ kind: 'loading' });
  // Bumping the attempt re-runs the load effect: the retry path of the
  // error banner and the refresh bus notifications.
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) {
      return undefined; // The redirect branch of the screen owns this render.
    }
    let isEffectCurrent = true;
    setState({ kind: 'loading' });
    loadScreenData()
      .then((data) => {
        if (isEffectCurrent) {
          setState({ kind: 'ready', data });
        }
      })
      .catch(() => {
        // One error state for every endpoint of the screen: the screens
        // have no meaningful partial data.
        if (isEffectCurrent) {
          setState({ kind: 'failed' });
        }
      });
    return () => {
      isEffectCurrent = false;
    };
  }, [loadScreenData, loadAttempt, enabled]);

  useEffect(() => {
    const unsubscribeFromRefresh = dataRefreshBus.subscribe(() => {
      setLoadAttempt((attempt) => attempt + 1);
    });
    return unsubscribeFromRefresh;
  }, []);

  const retry = useCallback(() => {
    setLoadAttempt((attempt) => attempt + 1);
  }, []);

  return { state, retry };
}