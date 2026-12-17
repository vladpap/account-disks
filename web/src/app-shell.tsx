import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import type { ApiClient } from './api/api-client.js';
import { ActionOverlays } from './screens/action-overlays.js';
import { MainScreen } from './screens/main-screen.js';
import { ProjectScreen } from './screens/project-screen.js';

/**
 * The authenticated application shell (issues #40 and #41): the routing
 * frame of the mini app.
 *
 * Variant B «По проектам» (spec #19): the main screen and the project
 * screen are routes under real URLs — the server serves the built SPA
 * with history fallback (server/src/spa/static-serving.ts), so deep
 * links and reloads land on the app shell. The action bottom sheets are
 * NOT routes: ActionOverlays mounts beside the router and opens over
 * whichever screen is current (overlay state). Unknown paths return to
 * the main screen; the frame has no other screens until tickets
 * #42–#46.
 *
 * The session API client travels down from the auth gate as a prop
 * (ticket #41): the data screens and the action overlays (ticket #45)
 * submit through this one client, so the initData credential never
 * leaves the gate/client seam and every request of the launch shares a
 * single session object.
 */

/** Props of the application shell. */
export interface AppShellProps {
  /** The session API client created by the auth gate; stable identity. */
  apiClient: ApiClient;
}

/**
 * Renders the routing frame with the session client.
 *
 * @param props The session API client for the screens and the overlays.
 * @returns The router frame with the action overlays mounted beside it.
 */
export function AppShell({ apiClient }: AppShellProps) {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<MainScreen apiClient={apiClient} />} />
        <Route path="/project/:projectId" element={<ProjectScreen apiClient={apiClient} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <ActionOverlays apiClient={apiClient} />
    </BrowserRouter>
  );
}
