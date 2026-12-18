import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AdminSection } from './admin/admin-section.js';
import { canOpenAdminSection } from './admin/admin-access.js';
import { ADMIN_SECTION_ROOT_PATH } from './admin/admin-nav.js';
import type { ApiClient } from './api/api-client.js';
import type { CurrentMember } from './api/types.js';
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
 * the main screen.
 *
 * The admin section (issue #48, spec #20) registers here as routes
 * under /admin, rendered only when the member is an administrator
 * (canOpenAdminSection over the captured GET /api/me payload); a
 * participant is sent back to the main screen. That gate is hiding
 * only, never protection — every admin endpoint enforces the role
 * server-side, so a participant who bypasses the interface still gets
 * a 403 from the API (ADR 0001).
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
  /** The member from the initData session check (GET /api/me); the isAdmin flag gates the admin section (issue #48). */
  member: CurrentMember;
}

/**
 * Renders the routing frame with the session client and the member role.
 *
 * @param props The session API client and the current member.
 * @returns The router frame with the action overlays mounted beside it.
 */
export function AppShell({ apiClient, member }: AppShellProps) {
  // The role gate of the admin section (issue #48): visible only to
  // administrators. Hiding only — the API is the real guard.
  const opensAdminSection = canOpenAdminSection(member);

  return (
    <BrowserRouter>
      <Routes>
        <Route
          path="/"
          element={<MainScreen apiClient={apiClient} isAdmin={member.isAdmin} />}
        />
        <Route path="/project/:projectId" element={<ProjectScreen apiClient={apiClient} />} />
        <Route
          path={`${ADMIN_SECTION_ROOT_PATH}/*`}
          element={opensAdminSection ? <AdminSection apiClient={apiClient} /> : <Navigate to="/" replace />}
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <ActionOverlays apiClient={apiClient} />
    </BrowserRouter>
  );
}
