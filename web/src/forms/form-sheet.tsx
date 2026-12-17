import { Fragment, useState, type ReactNode } from 'react';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';

/**
 * The shared bottom-sheet frame of the form sheets (spec #19).
 *
 * Every form sheet («Поступление», «Свои носители», «Отдача») opens as a
 * controlled BottomSheet with the same documented setup: purpose="form"
 * (Escape only; scrim and swipe are blocked so entered data is
 * protected) and height="tall" (the documented setup for sheets with
 * text inputs: near-full height and the mobile-keyboard accommodation).
 * This module owns that frame once, so the sheets keep only their own
 * form content.
 *
 * The sheet keeps its children mounted while closed, so every opening
 * must start from a fresh draft: the wrapper remounts its children with
 * a new key the moment the sheet opens (a render-phase state
 * adjustment, so the fresh form is what the opening animation shows).
 */

/**
 * Returns a form key that increments on every opening of the sheet.
 *
 * The key is the remount signal of the fresh-draft rule: the sheet
 * keeps its children mounted while closed, so a new opening must mount
 * the form afresh instead of resuming the previous draft. The state
 * adjustment runs in the render phase, so the fresh children are what
 * the opening animation shows.
 *
 * @param isOpen Whether the sheet is currently open.
 * @returns The current form key; stable while the sheet stays open.
 */
export function useFreshFormKey(isOpen: boolean): number {
  const [wasOpen, setWasOpen] = useState(isOpen);
  const [formKey, setFormKey] = useState(0);
  if (isOpen && !wasOpen) {
    setWasOpen(true);
    setFormKey((key) => key + 1);
  }
  if (!isOpen && wasOpen) {
    setWasOpen(false);
  }
  return formKey;
}

/** Props of the shared form bottom sheet. */
export interface FormBottomSheetProps {
  /** Whether the sheet is open (controlled by the caller). */
  isOpen: boolean;
  /** Reports open-state changes (Escape, or the close after a save). */
  onOpenChange: (isOpen: boolean) => void;
  /** The accessible label of the sheet. */
  label: string;
  /** The form content; remounts fresh on every opening. */
  children: ReactNode;
}

/**
 * The controlled form sheet every form sheet shares.
 *
 * @param props The open state, the open-state callback, the label, and
 *   the form content.
 * @returns The BottomSheet frame with purpose="form", height="tall",
 *   padding={4}; its children remount fresh on every opening.
 */
export function FormBottomSheet({
  isOpen,
  onOpenChange,
  label,
  children,
}: FormBottomSheetProps) {
  const formKey = useFreshFormKey(isOpen);
  return (
    <BottomSheet
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      label={label}
      purpose="form"
      height="tall"
      padding={4}
    >
      {isOpen ? <Fragment key={formKey}>{children}</Fragment> : null}
    </BottomSheet>
  );
}