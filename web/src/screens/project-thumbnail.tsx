import type { ApiClient } from '../api/api-client.js';
import { PhotoThumbnail } from './photo-thumbnail.js';

/**
 * The project thumbnail of a main-screen row (ticket #41, story 6).
 *
 * The blob-URL photo pattern (fetch the bytes through the API client,
 * render the object URL, revoke on unmount) lives in PhotoThumbnail —
 * extracted there when ticket #43's receipt cards needed the same
 * pattern; this component only pins the project-row wording of the
 * accessible name.
 */

/** Props of the project thumbnail. */
export interface ProjectThumbnailProps {
  /** The session API client; fetches the photo bytes with the header. */
  apiClient: ApiClient;
  /** The project's photoPath (storage path), or null when there is no photo. */
  photoPath: string | null;
  /** The project name, used for the image's accessible name. */
  projectName: string;
}

/**
 * Renders one project's thumbnail with the project-row alt text.
 *
 * @param props The session client, the photo path, and the project name.
 * @returns The Astryx Thumbnail for the main-screen row.
 */
export function ProjectThumbnail({ apiClient, photoPath, projectName }: ProjectThumbnailProps) {
  return (
    <PhotoThumbnail
      apiClient={apiClient}
      photoPath={photoPath}
      alt={`Миниатюра проекта «${projectName}»`}
    />
  );
}