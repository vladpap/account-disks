// Copyright (c) Meta Platforms, Inc. and affiliates.

import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutHeader,
  StackItem,
  VStack,
} from '@astryxdesign/core/Layout';
import { Heading } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@astryxdesign/core/SegmentedControl';
import { screenFrameStyles } from './frame-styles.js';

/**
 * Project screen of the participant mini app (issue #40, spec #19
 * stories 11 and 14).
 *
 * The same Astryx frame as the main screen (incident-console template),
 * shaped for one project: a back control and the «Проект» title in the
 * header, the SAME segment control that works inside the project
 * (story 14 — «В наличии» / «Отдан заказчику», GLOSSARY.md terms), and
 * the card list area. The card rows, their photos, and the «Отдать»
 * action arrive with tickets #43–#44; until then the area is an
 * empty-state placeholder that names the route parameter, so the
 * routing frame (project screens as real URLs under history fallback)
 * is observable.
 */

/** Segment values; the visible labels are GLOSSARY.md terms. */
const IN_STOCK_SEGMENT = 'in-stock';
const HANDED_OVER_SEGMENT = 'handed-over';

/**
 * The project screen for the route parameter of the current URL.
 *
 * @returns The framed project screen; the card list stays a
 *   placeholder until tickets #43–#44 connect GET /api/receipts.
 */
export function ProjectScreen() {
  const navigate = useNavigate();
  const { projectId } = useParams<{ projectId: string }>();
  const [segment, setSegment] = useState<string>(IN_STOCK_SEGMENT);

  return (
    <Layout
      height="fill"
      header={
        <LayoutHeader hasDivider>
          <HStack gap={3} vAlign="center" wrap="wrap">
            <StackItem size="fill">
              <HStack gap={2} vAlign="center">
                <Button
                  label="Назад"
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon="chevronLeft" size="sm" />}
                  onClick={() => navigate('/')}
                />
                <Heading level={1}>Проект</Heading>
              </HStack>
            </StackItem>
            <SegmentedControl
              label="Сегмент поступлений"
              value={segment}
              onChange={setSegment}
              size="sm"
            >
              <SegmentedControlItem label="В наличии" value={IN_STOCK_SEGMENT} />
              <SegmentedControlItem
                label="Отдан заказчику"
                value={HANDED_OVER_SEGMENT}
              />
            </SegmentedControl>
          </HStack>
        </LayoutHeader>
      }
      content={
        <LayoutContent role="main" padding={0}>
          <VStack gap={0} style={screenFrameStyles.contentFill}>
            <StackItem size="fill" style={screenFrameStyles.rows}>
              <EmptyState
                title={`Проект №${projectId ?? ''}`}
                description="Список поступлений проекта появится здесь после подключения данных."
              />
            </StackItem>
          </VStack>
        </LayoutContent>
      }
    />
  );
}