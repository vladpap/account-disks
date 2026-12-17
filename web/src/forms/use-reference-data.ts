import { useCallback, useEffect, useState } from 'react';
import type { ApiClient } from '../api/api-client.js';
import type { MediaTypeSummary, ProjectSummary } from '../api/types.js';
import type { ReferenceData } from './form-data.js';

/**
 * The reference-data loading hook of the form sheets (spec #19).
 *
 * The intake and own-media sheets load the same two справочник lists
 * the moment they mount — the media types (GET /api/media-types) and
 * the projects (GET /api/projects) — with the same loading/error state
 * machine: a failure keeps the form unusable but retryable, and the
 * retry re-runs the load. This hook owns that machine once; the sheets
 * supply the client and the form's failure copy.
 */

/** The reference-data state a form sheet renders from. */
export interface ReferenceDataState {
  /** The loaded lists, null until the load succeeds. */
  referenceData: ReferenceData | null;
  /** The Russian failure copy, null while there is no failure. */
  referenceDataError: string | null;
  /** True while a load is in flight (including the mount load). */
  isLoadingReferenceData: boolean;
  /** Re-runs the load; the retry path of the failure banner. */
  reloadReferenceData: () => Promise<void>;
}

/**
 * Loads the справочник of media types and the project list, on mount
 * and on every retry.
 *
 * @param apiClient The session API client; every request carries the
 *   initData header.
 * @param mapFailureToMessage The form's failure mapping (story 25); a
 *   thrown failure becomes the Russian banner copy.
 * @returns The reference-data state and the retry action.
 */
export function useReferenceData(
  apiClient: ApiClient,
  mapFailureToMessage: (failure: unknown) => string,
): ReferenceDataState {
  const [referenceData, setReferenceData] = useState<ReferenceData | null>(null);
  const [referenceDataError, setReferenceDataError] = useState<string | null>(null);
  const [isLoadingReferenceData, setIsLoadingReferenceData] = useState(true);

  const loadReferenceData = useCallback(async (): Promise<void> => {
    setIsLoadingReferenceData(true);
    setReferenceDataError(null);
    try {
      const [mediaTypes, projects] = await Promise.all([
        apiClient.request<MediaTypeSummary[]>('/api/media-types'),
        apiClient.request<ProjectSummary[]>('/api/projects'),
      ]);
      setReferenceData({ mediaTypes, projects });
    } catch (error) {
      setReferenceDataError(mapFailureToMessage(error));
    } finally {
      setIsLoadingReferenceData(false);
    }
  }, [apiClient, mapFailureToMessage]);

  useEffect(() => {
    void loadReferenceData();
  }, [loadReferenceData]);

  return {
    referenceData,
    referenceDataError,
    isLoadingReferenceData,
    reloadReferenceData: loadReferenceData,
  };
}