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
 */
export function AppShell() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<MainScreen />} />
        <Route path="/project/:projectId" element={<ProjectScreen />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <ActionOverlays />
    </BrowserRouter>
  );
}