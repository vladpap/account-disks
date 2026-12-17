import { VStack } from '@astryxdesign/core/Layout';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Button } from '@astryxdesign/core/Button';
import { NETWORK_FAILURE_MESSAGE } from '../api/failure-copy.js';
import { fullViewportHeight } from '../screens/frame-styles.js';
import type { AuthFailureState } from './auth-state.js';

/**
 * The auth screens of the mini app frame (issue #40, spec #19 story 3).
 *
 * Every state here is driven by a real condition, never simulated:
 * - the page opened outside Telegram (no initData from the SDK);
 * - the session check (GET /api/me) is in flight;
 * - the check failed with one of the mapped AuthFailureState values.
 *
 * All texts are Russian and use GLOSSARY.md terms only. The two strings
 * the spec pins verbatim are kept exactly: «откройте в Telegram» and
 * «доступ запрещён». The server's English error messages are never
 * shown (story 25): the UI maps the status to these texts instead.
 *
 * The full-viewport centering uses the dynamic viewport height
 * (fullViewportHeight in screens/frame-styles.ts — its one documented
 * raw-value exception) so the state holds its position while the
 * Telegram webview's keyboard or toolbars resize the page.
 */

/**
 * The in-flight state while GET /api/me decides the session.
 *
 * @returns A centered spinner; the label names the indicator for
 *   screen readers.
 */
export function CheckingScreen() {
  return (
    <VStack hAlign="center" vAlign="center" height={fullViewportHeight}>
      <Spinner label="Проверка доступа" />
    </VStack>
  );
}

/**
 * The state for a page opened outside Telegram (no initData).
 *
 * @returns The pinned «откройте в Telegram» message explaining that the
 *   mini app works inside Telegram, opened from the pinned message link.
 */
export function OutsideTelegramScreen() {
  return (
    <VStack hAlign="center" vAlign="center" height={fullViewportHeight}>
      <EmptyState
        title="откройте в Telegram"
        description="Mini app работает внутри Telegram. Откройте её по ссылке из закреплённого сообщения в чате учёта."
      />
    </VStack>
  );
}

/** Props of the failure screen. */
export interface AuthFailureScreenProps {
  /** The mapped failure state to render. */
  failure: AuthFailureState;
  /**
   * Retry action: re-runs the session check. The session-expired state
   * reloads the page instead — a fresh launch brings a fresh initData.
   */
  onRetry: () => void;
}

/**
 * The failure texts per mapped state. The standing access-forbidden
 * state gets no retry (retrying cannot change membership); the transient,
 * network, and unknown states offer one; the session-expired state
 * explains the re-open path and offers a reload.
 */
const FAILURE_COPY: Record<
  AuthFailureState,
  { title: string; description: string; retry: 'none' | 'retry' | 'reload' }
> = {
  'access-forbidden': {
    title: 'доступ запрещён',
    description:
      'Доступ к mini app есть только у участников чата учёта. Обратитесь к администратору, чтобы вас добавили.',
    retry: 'none',
  },
  'session-expired': {
    title: 'Сессия истекла',
    description:
      'Откройте mini app заново по ссылке из закреплённого сообщения — при открытии сессия обновится.',
    retry: 'reload',
  },
  'transient-failure': {
    title: 'Сервис временно недоступен',
    description:
      'Не удалось проверить доступ: временная неполадка при проверке чата. Попробуйте ещё раз.',
    retry: 'retry',
  },
  // A network failure (fetch threw before any response) names the
  // connection: the cause may be the device or the route to the server,
  // not the chat-membership check the transient copy describes (finding
  // W2). The copy is the shared network-failure message of the form
  // sheets, so every network copy in the app says the same thing.
  'network-failure': {
    title: 'Не удалось проверить доступ',
    description: NETWORK_FAILURE_MESSAGE,
    retry: 'retry',
  },
  'unknown-error': {
    title: 'Что-то пошло не так',
    description: 'Не удалось проверить доступ. Попробуйте ещё раз.',
    retry: 'retry',
  },
};

/**
 * Renders the failure state of the session check.
 *
 * @param props The failure state and the retry action.
 * @returns The centered EmptyState with the Russian copy for the state;
 *   a retry button when retrying is meaningful for it.
 */
export function AuthFailureScreen({ failure, onRetry }: AuthFailureScreenProps) {
  const copy = FAILURE_COPY[failure];
  const retryAction =
    copy.retry === 'none' ? undefined : (
      <Button
        label={copy.retry === 'reload' ? 'Попробовать снова' : 'Повторить'}
        variant="primary"
        onClick={onRetry}
      />
    );
  return (
    <VStack hAlign="center" vAlign="center" height={fullViewportHeight}>
      <EmptyState title={copy.title} description={copy.description} actions={retryAction} />
    </VStack>
  );
}