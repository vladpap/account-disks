import type { OutboxEvent, OutboxStatus, SystemStatusNotification } from '../../api/types.js';

/**
 * The display mapping of the system-status screen (ticket #57): the
 * pure seam between the API payload and the Russian rows the screen
 * renders. No React and no Astryx here — the screen composes the values
 * these functions return into StatusDot, Text, and Link cells.
 *
 * Terminology: the event wording follows decision #5 and GLOSSARY.md
 * («поступление», «отдача», «свои носители» — the same terms the chat
 * captions use, so an administrator recognizes the event immediately);
 * the delivery statuses stay the domain's own terms — GLOSSARY.md does
 * not translate them and the spec (story 21) names them
 * pending / sent / failed.
 */

/**
 * The Russian display label of every outbox event (decision #5 wording,
 * GLOSSARY terms): the label the «Событие» column shows.
 */
export const OUTBOX_EVENT_LABELS: Readonly<Record<OutboxEvent, string>> = {
  intake: 'Поступление',
  handed_over: 'Отдача',
  own_media_handed_over: 'Свои носители',
};

/** The StatusDot variant plus the visible label of one delivery status. */
export interface NotificationStatusPresentation {
  /**
   * The StatusDot variant: error for the attention state (failed),
   * warning for the waiting state (pending), success for the delivered
   * state (sent). A subset of StatusDot's variants, declared here so
   * this module stays free of component imports.
   */
  readonly variant: 'success' | 'warning' | 'error';
  /** The visible status word — the domain term, untranslated. */
  readonly label: string;
}

/**
 * The presentation of every delivery status: failed is the attention
 * state the screen exists for (story 21), pending the not-yet-delivered
 * state, sent the delivered one.
 */
export const OUTBOX_STATUS_PRESENTATIONS: Readonly<
  Record<OutboxStatus, NotificationStatusPresentation>
> = {
  pending: { variant: 'warning', label: 'pending' },
  sent: { variant: 'success', label: 'sent' },
  failed: { variant: 'error', label: 'failed' },
};

/**
 * Returns the Russian display label of one outbox event.
 *
 * @param event The event the notification carries.
 * @returns The GLOSSARY-term label the «Событие» column shows.
 */
export function outboxEventLabel(event: OutboxEvent): string {
  return OUTBOX_EVENT_LABELS[event];
}

/**
 * Returns the StatusDot presentation of one delivery status.
 *
 * @param status The notification's delivery status.
 * @returns The dot variant and the visible (domain-term) label.
 */
export function notificationStatusPresentation(
  status: OutboxStatus,
): NotificationStatusPresentation {
  return OUTBOX_STATUS_PRESENTATIONS[status];
}

/**
 * Builds the card reference label of one notification: the project in
 * guillemets (the repo's UI quote style) plus the media type — the
 * card's identity in the domain, readable without the card screen.
 *
 * @param notification The notification whose card to label.
 * @returns The label the «Карточка» link shows, e.g. «Альфа» · диск.
 */
export function notificationCardLabel(notification: SystemStatusNotification): string {
  return `«${notification.projectName}» · ${notification.mediaTypeName}`;
}