import { HStack, StackItem, VStack } from '@astryxdesign/core/Layout';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { screenFrameStyles } from './frame-styles.js';

/**
 * The loading and failure views shared by the main and project screens
 * (spec #19).
 *
 * Both screens show the same skeleton rows while their data loads and
 * the same error banner with a retry when the load fails (the screens
 * have no partial state). This module owns both views once; the screens
 * keep only their ready-state rows.
 */

/** Props of the skeleton-rows loading view. */
export interface SkeletonRowsProps {
  /** The number of placeholder rows to show. */
  rowCount: number;
}

/**
 * The skeleton placeholder rows shown while the screen data loads.
 *
 * Each row mirrors a data row's shape: a square thumbnail placeholder
 * and two text placeholders.
 *
 * @param props The number of placeholder rows.
 * @returns The padded, aria-busy stack of skeleton rows.
 */
export function SkeletonRows({ rowCount }: SkeletonRowsProps) {
  return (
    <VStack gap={4} style={screenFrameStyles.paddedRegion} aria-busy="true">
      {Array.from({ length: rowCount }, (_unusedEntry, rowIndex) => (
        <HStack key={rowIndex} gap={3} vAlign="center">
          <Skeleton
            width="var(--spacing-12)"
            height="var(--spacing-12)"
            radius={2}
            index={rowIndex}
          />
          <StackItem size="fill">
            <VStack gap={2}>
              <Skeleton width="55%" height="var(--spacing-4)" radius={2} index={rowIndex} />
              <Skeleton width="30%" height="var(--spacing-3)" radius={2} index={rowIndex} />
            </VStack>
          </StackItem>
        </HStack>
      ))}
    </VStack>
  );
}

/** Props of the data-load failure view. */
export interface DataLoadErrorProps {
  /** Re-runs the load: the retry action of the banner. */
  onRetry: () => void;
}

/**
 * The error banner shown when the screen data failed to load: one error
 * state for every endpoint of the screen, with a retry.
 *
 * @param props The retry action.
 * @returns The padded stack with the error banner and its retry button.
 */
export function DataLoadError({ onRetry }: DataLoadErrorProps) {
  return (
    <VStack gap={3} style={screenFrameStyles.paddedRegion}>
      <Banner
        status="error"
        title="Не удалось загрузить данные"
        description="Проверьте соединение и повторите попытку."
        endContent={
          <Button
            label="Повторить"
            variant="secondary"
            onClick={onRetry}
          />
        }
      />
    </VStack>
  );
}