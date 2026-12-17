import { useCallback, useEffect, useState } from 'react';
import { createApiClient, type ApiClient } from '../api/api-client.js';
import type { CurrentMember } from '../api/types.js';
import { AppShell } from '../app-shell.js';
import { mapThrownAuthFailureToState, type AuthFailureState } from './auth-state.js';
import { AuthFailureScreen, CheckingScreen } from './auth-screens.js';

/**
 * The session gate of the mini app (issue #40).
 *
 * Inside Telegram the gate verifies the session exactly once per launch:
 * GET /api/me with the initData header (the response shape mirrors
 * CurrentMemberResponse in server/src/routes/me.ts, typed as
 * CurrentMember). The gate captures the member payload — the Telegram
 * id and the isAdmin flag — and hands it to the app shell: the role
 * decides whether the admin section shows (issue #48; hiding only, the
 * API is the real guard). The server's answer decides what the user
 * sees — a real condition, never a simulated state:
 *
 * - 200 → the app shell renders with the member;
 * - 401/403/503 → the mapped AuthFailureState screen (see auth-state.ts);
 * - a network failure (fetch itself throws before any response) → the
 *   network-failure state, whose copy names the connection: the cause
 *   may be the device or the route to the server, not the chat-membership
 *   check (spec review finding W2).
 *
 * The gate creates the session API client once per launch and hands it
 * to the app shell (ticket #41): the data screens fetch through it, so
 * the initData credential never leaves the gate/client seam, and the
 * client's stable identity keeps the screens' load effects from
 * re-running on every render. The gate never logs the credential.
 */

/** Props of the session gate. */
export interface AuthGateProps {
  /** The Telegram WebApp initData read at bootstrap. */
  initData: string;
}

/** The gate's internal state: checking, authenticated, or failed. */
type GateState =
  | { kind: 'checking' }
  | { kind: 'ready'; member: CurrentMember }
  | { kind: 'failed'; failure: AuthFailureState };

/**
 * Runs the session check and renders the matching screen.
 *
 * @param props The initData read from the Telegram WebApp SDK.
 * @returns The checking spinner, the failure screen, or the app shell.
 */
export function AuthGate({ initData }: AuthGateProps) {
  const [state, setState] = useState<GateState>({ kind: 'checking' });
  // One client per gate mount: the useState initializer runs once, so
  // every consumer sees the same stable object.
  const [apiClient] = useState<ApiClient>(() => createApiClient(initData));

  const checkSession = useCallback(async (): Promise<void> => {
    setState({ kind: 'checking' });
    try {
      // The member payload is captured (issue #48): the isAdmin flag
      // travels to the shell, which gates the admin section with it.
      const member = await apiClient.request<CurrentMember>('/api/me');
      setState({ kind: 'ready', member });
    } catch (error) {
      // An ApiError maps by its status; a thrown value without a
      // response is a network failure (see mapThrownAuthFailureToState).
      setState({ kind: 'failed', failure: mapThrownAuthFailureToState(error) });
    }
  }, [apiClient]);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  if (state.kind === 'checking') {
    return <CheckingScreen />;
  }
  if (state.kind === 'ready') {
    return <AppShell apiClient={apiClient} member={state.member} />;
  }
  return (
    <AuthFailureScreen
      failure={state.failure}
      onRetry={state.failure === 'session-expired' ? reloadPage : checkSession}
    />
  );
}

/**
 * Reloads the page: a fresh launch brings a fresh initData from the
 * Telegram SDK, which is the recovery for an expired session.
 */
function reloadPage(): void {
  window.location.reload();
}