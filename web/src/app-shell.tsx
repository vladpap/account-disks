import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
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
 * The session credential (initData) flows from the gate to the action
 * overlays so the intake form (issue #45) can submit through the same
 * API client seam every request goes through.
 */

/** Props of the application shell. */
export interface AppShellProps {
  /** The Telegram WebApp initData read at bootstrap. */
  initData: string;
}

/**
 * Renders the routed screens with the action overlays beside them.
 *
 * @param props The initData the overlays' API client is built from.
 * @returns The router frame with the action overlays mounted beside it.
 */
export function AppShell({ initData }: AppShellProps) {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<MainScreen />} />
        <Route path="/project/:projectId" element={<ProjectScreen />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <ActionOverlays initData={initData} />
    </BrowserRouter>
  );
}