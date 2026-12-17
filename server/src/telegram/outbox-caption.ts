/**
 * Builds the messages the outbox sender writes to the chat.
 *
 * Decision #5 (issue #18) fixes the wording of the three events the outbox
 * carries: intake («поступление»), handover («отдача»), and own-media
 * handover («свои носители»). One event becomes exactly one message, so
 * the event caption is the whole story the chat receives — a pure function
 * of the event and the two names its templates fill in.
 *
 * Issue #37 adds the second message: when a notification exhausts its
 * attempts and is finalized as `failed`, the accounting group receives a
 * final-non-delivery notice (product-owner decision 17.12.2026). Its
 * wording uses the glossary terms so the administrators reading the chat
 * recognize the event immediately.
 *
 * Both builders are pure functions, unit-tested without a database or
 * Telegram (issue #18, Testing Decisions: "unit tests only for pure
 * functions ... the event caption line").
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

/** The facts the final-non-delivery notice names (issue #37). */
export interface OutboxFailureNoticeFacts {
  /** Display name of the project the receipt belongs to (glossary: "Проект"). */
  projectName: string;
  /**
   * Outbox row id, so an administrator can find the very notification the
   * notice talks about in the outbox data (and later in the admin UI).
   */
  outboxId: number;
  /** Attempts recorded on the row when it was finalized as `failed`. */
  attempts: number;
}

/**
 * Glossary phrases naming each event in the failure notice. The notice
 * speaks the language of GLOSSARY.md («поступление», «отдача», «свои
 * носители») so the administrators reading the chat recognize the event
 * without looking anything up.
 */
const OUTBOX_EVENT_PHRASES: Record<OutboxEvent, string> = {
  intake: 'поступление',
  handed_over: 'отдача',
  own_media_handed_over: 'отдача своих носителей',
};

/**
 * Builds the final-non-delivery notice for the accounting group
 * (issue #37, product-owner decision 17.12.2026): sent when a row exhausts
 * MAX_SEND_ATTEMPTS and becomes `failed`, it names the event, the project,
 * the outbox row, and how many attempts were made.
 *
 * @param event The outbox event type.
 * @param facts Project name, outbox row id, and the attempt count.
 * @returns The notice text, ready for the Bot API.
 * @throws If the event carries a value the outbox_event_valid CHECK
 *   should have excluded; the Record lookup stays exhaustive, so a new
 *   event type forces a new phrase at compile time instead.
 */
export function buildOutboxFailureNotice(
  event: OutboxEvent,
  facts: OutboxFailureNoticeFacts,
): string {
  return (
    `Уведомление окончательно не доставлено: ${OUTBOX_EVENT_PHRASES[event]}, ` +
    `проект „${facts.projectName}“ (уведомление №${facts.outboxId}, ` +
    `попыток: ${facts.attempts}). Статус: failed.`
  );
}