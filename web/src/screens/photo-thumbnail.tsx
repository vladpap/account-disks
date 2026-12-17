import { useEffect, useState } from 'react';
import { Thumbnail } from '@astryxdesign/core/Thumbnail';
import type { ApiClient } from '../api/api-client.js';
import { photoUrlFromStoragePath } from '../api/photo-url.js';

/**
 * The blob-URL photo thumbnail of the mini app (extracted from the
 * project thumbnail of ticket #41 for the receipt cards of ticket
 * #43 — the same pattern, one implementation).
 *
 * Why the bytes are fetched instead of pointed at: the photo route
 * (GET /api/photos/..., issue #70) requires the x-telegram-init-data
 * session header like every /api route, and an <img src> cannot send
 * headers. So this component fetches the photo bytes through the API
 * client (which attaches the header), wraps them in an object URL, and
 * renders that URL — the object URL is revoked when the component
 * unmounts or the photo path changes, so no blob leaks.
 *
 * The thumbnail is decorative: a failed fetch keeps the component's
 * built-in placeholder instead of surfacing an error, because the
 * surrounding row stays fully usable without it.
 */

/** Props of the photo thumbnail. */
export interface PhotoThumbnailProps {
  /** The session API client; fetches the photo bytes with the header. */
  apiClient: ApiClient;
  /** The entity's photoPath (storage path), or null when there is no photo. */
  photoPath: string | null;
  /** The image's accessible name (alt text). */
  alt: string;
}

/**
 * Renders one entity's photo: a skeleton while the photo loads, the
 * photo once fetched, and the placeholder when there is no photo or
 * the fetch failed.
 *
 * @param props The session client, the photo path, and the alt text.
 * @returns The Astryx Thumbnail fed by an object URL of the fetched bytes.
 */
export function PhotoThumbnail({ apiClient, photoPath, alt }: PhotoThumbnailProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  // An entity without a photoPath never loads; one with a photo starts
  // in the loading state until the bytes arrive (or fail).
  const [isPhotoLoading, setIsPhotoLoading] = useState(photoPath !== null);

  useEffect(() => {
    const photoUrl = photoUrlFromStoragePath(photoPath);
    if (photoUrl === null) {
      return undefined; // No photo (or an unexpected path): the placeholder stands.
    }

    // Guards against two races: unmount during the fetch (the object
    // URL must never be created after cleanup) and a photoPath change
    // during the fetch (the stale response must not win).
    let isEffectCurrent = true;
    let objectUrl: string | null = null;

    void (async () => {
      try {
        const photoBlob = await apiClient.requestBlob(photoUrl);
        if (!isEffectCurrent) {
          return;
        }
        objectUrl = URL.createObjectURL(photoBlob);
        setImageUrl(objectUrl);
      } catch {
        // Decorative image: a failed fetch keeps the placeholder.
      } finally {
        if (isEffectCurrent) {
          setIsPhotoLoading(false);
        }
      }
    })();

    return () => {
      isEffectCurrent = false;
      if (objectUrl !== null) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [apiClient, photoPath]);

  return <Thumbnail src={imageUrl ?? undefined} alt={alt} isLoading={isPhotoLoading} />;
}