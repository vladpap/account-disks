/**
 * Reads the open project from the current route (issue #45, story 16).
 *
 * The intake sheet is an overlay beside the router (the frame mounts
 * ActionOverlays next to the Routes), so it cannot use route params —
 * it reads the location path instead. The project route is exactly
 * `/project/:projectId` (app-shell.tsx); anything else means the sheet
 * was opened from the main screen and there is no project to pre-fill.
 */

/** The project route pattern: /project/<id>, one optional trailing slash. */
const PROJECT_ROUTE_PATTERN = /^\/project\/(\d+)\/?$/;

/** Smallest project id the server accepts (zod min 1, receipts.ts). */
const MIN_PROJECT_ID = 1;

/**
 * Parses the project id out of a location path.
 *
 * @param pathname The router location path (no query, no hash).
 * @returns The project id when the path is the project route with an
 *   id of at least 1, null otherwise (main screen, malformed id).
 */
export function parseProjectIdFromPath(pathname: string): number | null {
  const match = PROJECT_ROUTE_PATTERN.exec(pathname);
  if (match === null) {
    return null;
  }
  const projectId = Number.parseInt(match[1] ?? '', 10);
  if (!Number.isFinite(projectId) || projectId < MIN_PROJECT_ID) {
    return null;
  }
  return projectId;
}