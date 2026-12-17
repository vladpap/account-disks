import { useMemo, useState, type CSSProperties } from 'react';
import { useLocation } from 'react-router-dom';
import { VStack } from '@astryxdesign/core/Layout';
import { Button } from '@astryxdesign/core/Button';
import { createApiClient } from '../api/api-client.js';
import { IntakeSheet } from '../intake/intake-sheet.js';
import { parseProjectIdFromPath } from '../intake/current-project.js';
import { OwnMediaSheet } from '../own-media/own-media-sheet.js';

/**
 * Action overlays of the mini app frame (issues #40 and #45, spec #19
 * variant B).
 *
 * Variant B has no bottom tab bar: the floating ACTION PANEL with the
 * two buttons «Поступление» and «Свои носители» (решение #4) opens the
 * action bottom sheets as OVERLAY STATE over the current screen — never
 * as separate routes. One state value names the open sheet, the panel
 * buttons set it, and the sheets are controlled BottomSheets that close
 * through onOpenChange.
 *
 * The intake sheet is the real form now (ticket #45): purpose="form" +
 * height="tall" per the frame's documented setup, pre-filled with the
 * open project when the route is /project/:id (story 16). The own-media
 * sheet is the real short form too (ticket #46, story 24): same
 * purpose="form" + height="tall" setup, existing projects only, the
 * card born «отдан заказчику». Astryx has no FAB component, so the
 * panel is a Button stack with elevation, pinned to the bottom-right
 * corner with token offsets (docs layout).
 */

/** The action sheets the floating panel opens. */
type ActionSheetName = 'intake' | 'own-media';

/** Panel and sheet geometry, design tokens only (no raw hex/px). */
const overlayStyles: Record<string, CSSProperties> = {
  floatingPanel: {
    position: 'fixed',
    bottom: 'var(--spacing-4)',
    right: 'var(--spacing-4)',
  },
};

/** Props of the action overlays. */
export interface ActionOverlaysProps {
  /**
   * The Telegram WebApp initData read at bootstrap; the API client the
   * intake form submits through attaches it to every request.
   */
  initData: string;
}

/**
 * The floating action panel and the two action bottom sheets.
 *
 * @param props The initData the session API client is built from.
 * @returns The fixed panel (bottom-right, two elevated buttons) and the
 *   controlled sheets; sheet state lives here as overlay state, beside
 *   the router, over whichever screen is current.
 */
export function ActionOverlays({ initData }: ActionOverlaysProps) {
  const [openSheet, setOpenSheet] = useState<ActionSheetName | null>(null);
  // One client per session: the frame's single request seam (api-client).
  const apiClient = useMemo(() => createApiClient(initData), [initData]);
  // The sheet lives beside the router, so it reads the open project from
  // the location path (story 16); the main screen has none.
  const location = useLocation();
  const currentProjectId = parseProjectIdFromPath(location.pathname);

  const openSheetNamed = (name: ActionSheetName): void => {
    setOpenSheet(name);
  };

  const onOpenChangeFor =
    (name: ActionSheetName) =>
    (isOpen: boolean): void => {
      setOpenSheet(isOpen ? name : null);
    };

  return (
    <>
      <VStack gap={2} hAlign="end" style={overlayStyles.floatingPanel}>
        <Button
          label="Поступление"
          variant="primary"
          elevation="high"
          onClick={() => openSheetNamed('intake')}
        />
        <Button
          label="Свои носители"
          variant="secondary"
          elevation="high"
          onClick={() => openSheetNamed('own-media')}
        />
      </VStack>
      <IntakeSheet
        apiClient={apiClient}
        isOpen={openSheet === 'intake'}
        onOpenChange={onOpenChangeFor('intake')}
        currentProjectId={currentProjectId}
      />
      <OwnMediaSheet
        apiClient={apiClient}
        isOpen={openSheet === 'own-media'}
        onOpenChange={onOpenChangeFor('own-media')}
        currentProjectId={currentProjectId}
      />
    </>
  );
}