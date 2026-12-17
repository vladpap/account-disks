import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import type { ApiClient } from './api/api-client.js';
import { ActionOverlays } from './screens/action-overlays.js';
import { MainScreen } from './screens/main-screen.js';
import { ProjectScreen } from './screens/project-screen.js';

/**
 * The authenticated application shell (issue #40): the routing frame of
 * the mini app.
 *
 * Variant B «По проектам» (spec #19): the main screen and the project
 * screen are routes under real URLs — the server serves the built SPA
 * with history fallback (server/src/spa/static-serving.ts), so deep
 * links and reloads land on the app shell. The action bottom sheets are
 * NOT routes: ActionOverlays mounts beside the router and opens over
 * whichever screen is current (overlay state). Unknown paths return to
 * the main screen; the frame has no other screens until tickets
 * #41–#46.
 *
 * The session API client travels down from the auth gate as a prop
 * (ticket #41): the screens fetch their data through it, so the
 * initData credential never leaves the gate/client seam.
 */

/** Props of the application shell. */
export interface AppShellProps {
  /** The session API client created by the auth gate; stable identity. */
  apiClient: ApiClient;
}

/**
 * Renders the routing frame with the session client.
 *
 * @param props The session API client for the data screens.
 * @returns The router, the screens, and the action overlays.
 */
export function AppShell({ apiClient }: AppShellProps) {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<MainScreen apiClient={apiClient} />} />
        <Route path="/project/:projectId" element={<ProjectScreen />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <ActionOverlays />
    </BrowserRouter>
  );
}