import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutHeader,
  StackItem,
  VStack,
} from '@astryxdesign/core/Layout';
import { Button } from '@astryxdesign/core/Button';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Icon } from '@astryxdesign/core/Icon';
import { List, ListItem } from '@astryxdesign/core/List';
import type { ApiClient } from '../api/api-client.js';
import { ADMIN_NAV_ITEMS, ADMIN_SECTION_ROOT_PATH } from './admin-nav.js';
import { AdministratorsScreen } from './administrators/administrators-screen.js';
import { JournalScreen } from './journal-screen.js';
import { AdminReceiptRegistryScreen } from './receipts/receipt-registry-screen.js';
import { ReceiptCardScreen } from './receipts/receipt-card-screen.js';
import { ReferenceDataScreen } from './reference-data/reference-data-screen.js';
import { SystemStatusScreen } from './system-status/system-status-screen.js';

/**
 * The admin section frame (issue #48, spec #20): the routes under
 * /admin and the navigation into the CRM screens.
 *
 * The role gate lives one level up — app-shell.tsx renders this
 * section only when canOpenAdminSection(member) holds, and sends a
 * participant back to the main screen. That gate is hiding only,
 * never protection: every admin endpoint enforces the role
 * server-side, so a participant who bypasses the interface still gets
 * a 403 from the API (ADR 0001).
 *
 * The frame itself is the repo's established Layout/LayoutHeader
 * pattern (see screens/main-screen.tsx), not a scaffolded shell
 * template — web/AGENTS.md forbids the StyleX compiler. The landing
 * at the section root is the navigation: one row per registry entry
 * (admin-nav.ts), dense rows per the Astryx rule. Every planned CRM
 * screen is registered (tickets #49–#57, with the backup mark of #68
 * on the system status), plus the card detail route of ticket #50.
 * Any other path inside the section returns to the landing, so a
 * stale deep link never dead-ends.
 */

/** Props of the admin section frame. */
export interface AdminSectionProps {
  /**
   * The session API client (initData header attached); created once by
   * the auth gate. It is consumed by the CRM screens registered in this
   * frame (issues #49–#57); the section landing does not use it — it is
   * pure navigation.
   */
  apiClient: ApiClient;
}

/**
 * Renders the routes of the admin section.
 *
 * @param props The session API client for the CRM screens.
 * @returns The routed section (landing plus the registered screens).
 */
export function AdminSection({ apiClient }: AdminSectionProps) {
  return (
    <Routes>
      <Route index element={<AdminLandingScreen />} />
      {/* The administrators screen (ticket #55, spec #20). */}
      <Route
        path="administrators"
        element={<AdministratorsScreen apiClient={apiClient} />}
      />
      {/* The справочники screen (issue #54): projects and media types. */}
      <Route
        path="reference-data"
        element={<ReferenceDataScreen apiClient={apiClient} />}
      />
      {/* The card registry (issue #49, spec #20): every card as dense
          rows, deleted ones marked; the row click opens the card screen
          at receipts/:receiptId, registered below. */}
      <Route
        path="receipts"
        element={<AdminReceiptRegistryScreen apiClient={apiClient} />}
      />
      {/* The card screen (issue #50, spec #20): one card's fields and
          its change history. A DETAIL route, not a nav entry — the
          registry row and the journal row navigate here; the wave-4
          tickets (#51, #52, #56) attach their action affordances to it. */}
      <Route
        path="receipts/:receiptId"
        element={<ReceiptCardScreen apiClient={apiClient} />}
      />
      <Route
        path="journal"
        element={<JournalScreen apiClient={apiClient} />}
      />
      {/* The system-status screen (ticket #57): the outbox
          notification statuses. Its card links point at
          /admin/receipts/:receiptId, registered by ticket #50. */}
      <Route
        path="system-status"
        element={<SystemStatusScreen apiClient={apiClient} />}
      />
      {/* Every planned CRM screen (#49–#57, with the backup mark of
          #68 on the system status) is registered; every other path
          (a stale deep link) returns to the section landing. */}
      <Route path="*" element={<Navigate to={ADMIN_SECTION_ROOT_PATH} replace />} />
    </Routes>
  );
}

/**
 * The section landing: the CRM navigation as rows.
 *
 * The header carries the section title and the way back to the
 * participant app (a deep-linked admin must not be stuck in /admin);
 * the content lists one row per registry entry, each navigating to
 * its path.
 *
 * @returns The framed landing with the navigation rows.
 */
function AdminLandingScreen() {
  const navigate = useNavigate();

  return (
    <Layout
      height="fill"
      header={
        <LayoutHeader hasDivider>
          <HStack gap={3} vAlign="center" wrap="wrap">
            <StackItem size="fill">
              <VStack gap={1}>
                <Heading level={1}>CRM</Heading>
                <Text color="secondary">Инструменты администратора</Text>
              </VStack>
            </StackItem>
            <Button
              label="Вернуться в приложение"
              variant="secondary"
              size="sm"
              onClick={() => navigate('/')}
            />
          </HStack>
        </LayoutHeader>
      }
      content={
        <LayoutContent role="main">
          <List hasDividers>
            {ADMIN_NAV_ITEMS.map((item) => (
              <ListItem
                key={item.path}
                itemKey={item.path}
                label={item.label}
                description={item.description}
                endContent={<Icon icon="chevronRight" size="sm" color="secondary" />}
                onClick={() => navigate(item.path)}
              />
            ))}
          </List>
        </LayoutContent>
      }
    />
  );
}