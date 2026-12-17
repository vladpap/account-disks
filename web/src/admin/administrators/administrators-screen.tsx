import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutHeader,
  StackItem,
  VStack,
} from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import type { ApiClient } from '../../api/api-client.js';
import type { AdministratorSummary } from '../../api/types.js';
import { dataRefreshBus } from '../../data/refresh-bus.js';
import {
  collectValidationFieldStatuses,
  type FieldStatuses,
} from '../../forms/form-data.js';
import { ADMIN_SECTION_ROOT_PATH } from '../admin-nav.js';
import { useScreenData } from '../../screens/screen-data.js';
import { DataLoadError, SkeletonRows } from '../../screens/screen-data-views.js';
import { fetchAdministrators } from './administrators-data.js';
import {
  mapAdministratorFailureToMessage,
  messageForAdministratorValidationDetail,
} from './administrators-errors.js';
import { grantAdministratorSchema } from './administrators-schema.js';

/**
 * The administrators screen (ticket #55, spec #20): the list of
 * administrators, granting the role, and revoking it — decisions #3,
 * #15, #16. The first administrator comes from the seed migration
 * (#17); from then on the composition changes only through this screen.
 *
 * The frame is the admin section's established Layout/LayoutHeader
 * pattern (the #48 landing, screens/main-screen.tsx), not a scaffolded
 * template — web/AGENTS.md forbids the StyleX compiler. The header
 * carries the screen title and the way back to the CRM landing, so a
 * deep link into /admin/administrators never gets stuck.
 *
 * Grant: the form has exactly two fields — the participant's Telegram
 * user id and display name. There is NO users-directory endpoint, so
 * there is no picker: the administrator types the id by hand (spec #20
 * ticket #55 does not demand one). The client zod mirror
 * (administrators-schema.ts) catches mistakes before the request goes
 * out; the server stays the validation authority. Granting is
 * idempotent server-side (an already-administrator grant is a success
 * no-op), so the form never blocks a repeat submission.
 *
 * Revoke: every revoke goes through an AlertDialog confirmation (the
 * repo's first destructive-action dialog) naming the participant and
 * the consequence; the dialog holds open with isActionLoading while the
 * request runs and closes on settle (the component's contract). The
 * last-administrator invariant (issue #20, spec #17 story 17) is
 * enforced server-side inside the revoke transaction; its 409
 * last_administrator answer renders as human Russian text through the
 * screen's failure copy (administrators-errors.ts) — «нельзя отозвать
 * права у последнего администратора…», GLOSSARY terminology.
 *
 * Refresh: every successful grant/revoke emits dataRefreshBus
 * (решение #5) and the screen refetches immediately through
 * useScreenData, so the list always reflects the saved state. Loading
 * shows skeleton rows, a failed load the error banner with a retry; an
 * empty list is impossible by the invariant but renders a graceful
 * EmptyState if the data ever says so.
 */

/** Number of skeleton rows shown while the list loads. */
const SKELETON_ROW_COUNT = 3;

/** Toast copy of a successful grant; screen-specific, never «запись». */
const GRANTED_TOAST_BODY = 'Права администратора выданы';

/** Toast copy of a successful revoke. */
const REVOKED_TOAST_BODY = 'Права администратора отозваны';

/** The grant form's field names; validation statuses key on them. */
type GrantFieldName = 'telegramUserId' | 'firstName';

/** Maps the grant schema's validation paths to the form's field names. */
const GRANT_FIELD_KEY_BY_VALIDATION_PATH: Readonly<Record<string, GrantFieldName>> = {
  telegramUserId: 'telegramUserId',
  firstName: 'firstName',
};

/** Props of the administrators screen. */
export interface AdministratorsScreenProps {
  /** The session API client (initData header attached); created once by the auth gate. */
  apiClient: ApiClient;
}

/**
 * Renders the administrators screen.
 *
 * @param props The session API client for the three endpoints.
 * @returns The framed screen: the grant form, the list, the revoke dialog.
 */
export function AdministratorsScreen({ apiClient }: AdministratorsScreenProps) {
  const navigate = useNavigate();
  const showToast = useToast();

  // The shared screen lifecycle (screen-data.ts): the load effect, the
  // retry, and the refresh-bus subscription — every successful
  // grant/revoke emits the bus and this screen refetches.
  const loadScreenData = useCallback(() => fetchAdministrators(apiClient), [apiClient]);
  const { state: screenState, retry } = useScreenData<AdministratorSummary[]>(loadScreenData);

  // The grant form draft and its inline states.
  const [telegramUserIdInput, setTelegramUserIdInput] = useState('');
  const [firstNameInput, setFirstNameInput] = useState('');
  const [grantFieldStatuses, setGrantFieldStatuses] = useState<FieldStatuses<GrantFieldName>>({});
  const [grantFormError, setGrantFormError] = useState<string | null>(null);
  const [isGranting, setIsGranting] = useState(false);

  // The revoke dialog state: the participant being revoked, the request
  // in flight, and the failure copy shown after the dialog closes.
  const [revocationTarget, setRevocationTarget] = useState<AdministratorSummary | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  /**
   * Validates the draft against the client mirror of the server body
   * schema, posts the JSON grant, and on success confirms it: the toast,
   * the immediate refresh through the bus (решение #5), and a cleared
   * form ready for the next participant. Failures land in the form's
   * error banner as human Russian text.
   */
  async function handleSubmitGrant(): Promise<void> {
    setGrantFormError(null);

    const parseResult = grantAdministratorSchema.safeParse({
      telegramUserId: telegramUserIdInput,
      firstName: firstNameInput,
    });
    if (!parseResult.success) {
      const { fieldStatuses: nextStatuses, formLevelMessage } = collectValidationFieldStatuses(
        parseResult.error.issues,
        GRANT_FIELD_KEY_BY_VALIDATION_PATH,
        messageForAdministratorValidationDetail,
      );
      setGrantFieldStatuses(nextStatuses);
      setGrantFormError(formLevelMessage);
      return;
    }

    setGrantFieldStatuses({});
    setIsGranting(true);
    try {
      await apiClient.request<unknown>('/api/admins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parseResult.data),
      });
      showToast({ body: GRANTED_TOAST_BODY, type: 'info' });
      dataRefreshBus.emit();
      setTelegramUserIdInput('');
      setFirstNameInput('');
    } catch (error) {
      setGrantFormError(mapAdministratorFailureToMessage(error));
    } finally {
      setIsGranting(false);
    }
  }

  /** Opens the revoke confirmation for one administrator. */
  function openRevokeDialog(administrator: AdministratorSummary): void {
    // A stale failure copy from a previous attempt must not linger.
    setRevokeError(null);
    setRevocationTarget(administrator);
  }

  /**
   * Revokes the target's role through DELETE /api/admins/:telegramUserId.
   * The dialog closes on settle in both outcomes (the component's
   * contract); a failure — the last-administrator invariant, a stale
   * list, a network failure — lands in the banner above the form as
   * human Russian text. A success emits the bus so the list refetches
   * immediately (решение #5).
   */
  async function handleConfirmRevoke(): Promise<void> {
    if (revocationTarget === null) {
      return;
    }
    setIsRevoking(true);
    try {
      await apiClient.request<unknown>(`/api/admins/${revocationTarget.telegramUserId}`, {
        method: 'DELETE',
      });
      setRevocationTarget(null);
      showToast({ body: REVOKED_TOAST_BODY, type: 'info' });
      dataRefreshBus.emit();
    } catch (error) {
      setRevocationTarget(null);
      setRevokeError(mapAdministratorFailureToMessage(error));
    } finally {
      setIsRevoking(false);
    }
  }

  /**
   * The list area content for the current state: skeleton rows while
   * loading, the error banner on failure, an EmptyState if the list is
   * empty (impossible by the invariant, but handled gracefully), and
   * the dense administrator rows when ready.
   */
  function renderAdministratorsArea() {
    if (screenState.kind === 'loading') {
      return <SkeletonRows rowCount={SKELETON_ROW_COUNT} />;
    }

    if (screenState.kind === 'failed') {
      return <DataLoadError onRetry={retry} />;
    }

    if (screenState.data.length === 0) {
      return (
        <EmptyState
          title="Администраторов нет"
          description="В системе всегда должен оставаться хотя бы один администратор — выдайте права через форму выше."
        />
      );
    }

    return (
      <List hasDividers>
        {screenState.data.map((administrator) => (
          <ListItem
            key={administrator.telegramUserId}
            itemKey={administrator.telegramUserId}
            label={administrator.firstName}
            description={`Telegram ID: ${administrator.telegramUserId}`}
            endContent={
              <Button
                label="Отозвать права"
                variant="ghost"
                size="sm"
                isDisabled={isRevoking}
                onClick={() => openRevokeDialog(administrator)}
              />
            }
          />
        ))}
      </List>
    );
  }

  return (
    <>
      <Layout
        height="fill"
        header={
          <LayoutHeader hasDivider>
            <HStack gap={3} vAlign="center" wrap="wrap">
              <StackItem size="fill">
                <VStack gap={1}>
                  <Heading level={1}>Администраторы</Heading>
                  <Text color="secondary">Выдача и отзыв прав</Text>
                </VStack>
              </StackItem>
              <Button
                label="Назад"
                variant="secondary"
                size="sm"
                onClick={() => navigate(ADMIN_SECTION_ROOT_PATH)}
              />
            </HStack>
          </LayoutHeader>
        }
        content={
          <LayoutContent role="main">
            <VStack gap={5}>
              {/* The revoke failure copy (e.g. the last-administrator
                  invariant): the dialog has closed by the time this
                  banner shows, so it lives above the form. */}
              {revokeError !== null ? <Banner status="error" title={revokeError} /> : null}

              <VStack gap={3}>
                <Heading level={2}>Выдать права</Heading>
                {/* No users-directory endpoint exists, so the id is
                    typed by hand — say so where the id is typed. */}
                <Text type="supporting">
                  Участник определяется по числовому идентификатору Telegram — справочника
                  участников в системе пока нет.
                </Text>
                {grantFormError !== null ? <Banner status="error" title={grantFormError} /> : null}
                <TextInput
                  label="Telegram ID"
                  description="Числовой идентификатор участника Telegram"
                  inputMode="numeric"
                  value={telegramUserIdInput}
                  onChange={setTelegramUserIdInput}
                  status={grantFieldStatuses.telegramUserId}
                  isDisabled={isGranting}
                  width="100%"
                />
                <TextInput
                  label="Имя"
                  value={firstNameInput}
                  onChange={setFirstNameInput}
                  status={grantFieldStatuses.firstName}
                  isDisabled={isGranting}
                  width="100%"
                />
                <Button
                  label="Выдать права"
                  variant="primary"
                  isDisabled={isGranting}
                  clickAction={handleSubmitGrant}
                  width="100%"
                />
              </VStack>

              <VStack gap={3}>
                <Heading level={2}>Список администраторов</Heading>
                {renderAdministratorsArea()}
              </VStack>
            </VStack>
          </LayoutContent>
        }
      />

      {/* The revoke confirmation: destructive by default, naming the
          participant and the consequence; it holds open with
          isActionLoading while the request runs and refuses to close
          mid-flight (Escape is inert then). */}
      <AlertDialog
        isOpen={revocationTarget !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !isRevoking) {
            setRevocationTarget(null);
          }
        }}
        title="Отозвать права администратора?"
        description={
          revocationTarget !== null
            ? `У участника «${revocationTarget.firstName}» (Telegram ID ${revocationTarget.telegramUserId}) будут отозваны права администратора.`
            : ''
        }
        actionLabel="Отозвать права"
        onAction={handleConfirmRevoke}
        cancelLabel="Отмена"
        isActionLoading={isRevoking}
      />
    </>
  );
}