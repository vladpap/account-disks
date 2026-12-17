/**
 * Builds the single caption line of a chat-notification event (issue #36).
 *
 * Decision #5 (issue #18) fixes the wording of the three events the outbox
 * carries: intake («поступление»), handover («отдача»), and own-media
 * handover («свои носители»). One event becomes exactly one message, so
 * the caption is the whole story the chat receives — it is a pure function
 * of the event and the two names its templates fill in, which keeps the
 * wording unit-testable without a database or Telegram (issue #18,
 * Testing Decisions: "unit tests only for pure functions ... the event
 * caption line").
 */
import type { OutboxEvent } from '../db/schema.js';

/** The names the caption templates fill in for one event. */
export interface OutboxCaptionFacts {
  /** Display name of the project the receipt belongs to (glossary: "Проект"). */
  projectName: string;
  /**
   * Name of the receipt's media type (glossary: "Носитель"); the intake
   * template does not use it, but the sender resolves all three rows with
   * one query, so the facts carry it uniformly.
   */
  mediaTypeName: string;
}

/**
 * Builds the one caption line for an outbox event (decision #5 wording).
 *
 * @param event The outbox event type.
 * @param facts Project and media-type names the templates fill in.
 * @returns The caption line, ready for the Bot API (the sender enforces
 *   the 1024-character limit itself).
 * @throws If the event carries a value the outbox_event_valid CHECK
 *   should have excluded; throwing keeps a schema drift from ever being
 *   sent to the chat as a wrong-looking message.
 */
export function buildOutboxEventCaption(event: OutboxEvent, facts: OutboxCaptionFacts): string {
  switch (event) {
    case 'intake':
      return `Поступило · проект „${facts.projectName}“`;
    case 'handed_over':
      return `Отдано · ${facts.mediaTypeName} проект „${facts.projectName}“`;
    case 'own_media_handed_over':
      return `Отданы свои носители · ${facts.mediaTypeName} проект „${facts.projectName}“`;
    default:
      // Unreachable while the schema CHECK holds; the explicit throw is
      // the same defensive style toReceiptCard uses for unknown kinds.
      throw new Error(`Outbox event "${event}" has no caption template`);
  }
}