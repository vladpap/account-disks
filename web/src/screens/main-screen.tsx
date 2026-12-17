// Copyright (c) Meta Platforms, Inc. and affiliates.

import { useState } from 'react';
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutHeader,
  StackItem,
  VStack,
} from '@astryxdesign/core/Layout';
import { Heading } from '@astryxdesign/core/Text';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@astryxdesign/core/SegmentedControl';
import { TextInput } from '@astryxdesign/core/TextInput';
import { screenFrameStyles } from './frame-styles.js';

/**
 * Main screen of the participant mini app (issue #40, spec #19
 * variant B «По проектам»).
 *
 * Scaffolded from the Astryx `incident-console` template — the closest
 * frame (header + search bar + segmented control + edge-to-edge row
 * queue) — and adapted to the phone-first product: variant B has no
 * side pane, and the template's own narrow-screen contract (rows keep
 * full width, detail surfaces in a bottom sheet) is exactly the variant
 * B shape. The frame, gaps, and padding are the template's; the
 * content is the frame only until the data screens land:
 *
 *   Frame: header (title + segment) | search row | rows (fill)
 *
 * Terminology: the segment labels are GLOSSARY.md terms verbatim
 * («В наличии» / «Отдан заказчику» — never the prototype's «в работе /
 * архив»); the search covers the project name and именование (story 8).
 * The summary counter «В наличии: N поступлений · M проектов» joins
 * the header in ticket #41 (решение #5), and the project rows arrive
 * with the same ticket — until then the rows area is an empty-state
 * placeholder, never mock data.
 */

/** Segment values; the visible labels are GLOSSARY.md terms. */
const IN_STOCK_SEGMENT = 'in-stock';
const HANDED_OVER_SEGMENT = 'handed-over';

/**
 * The main screen: the project list with search and the stock segment.
 *
 * @returns The framed main screen; rows stay an empty-state placeholder
 *   until ticket #41 connects GET /api/projects.
 */
export function MainScreen() {
  const [segment, setSegment] = useState<string>(IN_STOCK_SEGMENT);
  const [searchText, setSearchText] = useState('');

  return (
    <Layout
      height="fill"
      header={
        <LayoutHeader hasDivider>
          <HStack gap={3} vAlign="center" wrap="wrap">
            <StackItem size="fill">
              <Heading level={1}>Проекты</Heading>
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
            <HStack style={screenFrameStyles.searchRow}>
              <StackItem size="fill">
                <TextInput
                  type="search"
                  label="Поиск"
                  isLabelHidden
                  value={searchText}
                  onChange={setSearchText}
                  enterKeyHint="search"
                  hasClear
                  startIcon="search"
                  placeholder="Проект или именование"
                  width="100%"
                />
              </StackItem>
            </HStack>
            <StackItem size="fill" style={screenFrameStyles.rows}>
              <EmptyState
                title="Проектов пока нет"
                description="Список проектов появится здесь после подключения данных."
              />
            </StackItem>
          </VStack>
        </LayoutContent>
      }
    />
  );
}