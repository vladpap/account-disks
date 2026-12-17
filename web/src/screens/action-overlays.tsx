import { useState, type CSSProperties } from 'react';
import { VStack } from '@astryxdesign/core/Layout';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Heading, Text } from '@astryxdesign/core/Text';

/**
 * Action overlays of the mini app frame (issue #40, spec #19 variant B).
 *
 * Variant B has no bottom tab bar: the floating ACTION PANEL with the
 * two buttons «Поступление» and «Свои носители» (решение #4) opens the
 * action bottom sheets as OVERLAY STATE over the current screen — never
 * as separate routes. This module pins that mechanism: one state value
 * names the open sheet, the panel buttons set it, the sheets are
 * controlled BottomSheets that close through onOpenChange.
 *
 * The sheet contents are placeholders; the real intake form (ticket
 * #45) and own-media form (ticket #46) fill them and then switch the
 * sheets to purpose="form" + height="tall" (the documented setup for
 * sheets with text inputs, see the exploration notes). Astryx has no
 * FAB component, so the panel is a Button stack with elevation, pinned
 * to the bottom-right corner with token offsets (docs layout).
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

/** The placeholder copy shared by both sheets until their forms land. */
const FORM_COMING_DESCRIPTION = 'Форма появится в следующей версии приложения.';

/**
 * The floating action panel and the two action bottom sheets.
 *
 * @returns The fixed panel (bottom-right, two elevated buttons) and the
 *   controlled sheets; sheet state lives here as overlay state, beside
 *   the router, over whichever screen is current.
 */
export function ActionOverlays() {
  const [openSheet, setOpenSheet] = useState<ActionSheetName | null>(null);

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
      <BottomSheet
        isOpen={openSheet === 'intake'}
        onOpenChange={onOpenChangeFor('intake')}
        label="Поступление"
        padding={4}
      >
        <VStack gap={3}>
          <Heading level={2}>Поступление</Heading>
          <Text color="secondary">{FORM_COMING_DESCRIPTION}</Text>
        </VStack>
      </BottomSheet>
      <BottomSheet
        isOpen={openSheet === 'own-media'}
        onOpenChange={onOpenChangeFor('own-media')}
        label="Свои носители"
        padding={4}
      >
        <VStack gap={3}>
          <Heading level={2}>Свои носители</Heading>
          <Text color="secondary">{FORM_COMING_DESCRIPTION}</Text>
        </VStack>
      </BottomSheet>
    </>
  );
}