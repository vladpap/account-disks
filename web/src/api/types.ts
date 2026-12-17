/**
 * Client mirrors of the server API payload shapes the mini app reads
 * (spec #19, backend-core API).
 *
 * Validation stays on the server (zod schemas inside the route files,
 * spec #19 Implementation Decisions); these types only name the fields
 * the client consumes, mirroring the server interfaces one by one so a
 * field rename breaks the build here instead of at runtime:
 *
 * - CurrentMember ← server/src/routes/me.ts (CurrentMemberResponse)
 * - ProjectSummary ← server/src/routes/projects.ts (ProjectSummary)
 * - ReceiptListItem ← server/src/routes/receipts.ts (ReceiptCard + deletedAt
 *   + authorName; the server mirrors of domain/receipts.ts)
 * - ReceiptCardDetail ← server/src/domain/receipts.ts (issue #50; the
 *   GET /api/receipts/:id detail answer with deletedAt + author names)
 * - MediaTypeSummary ← server/src/routes/media-types.ts (MediaTypeSummary)
 * - InStockCounter, ReceiptListResponse ← server/src/routes/receipts.ts
 * - AdministratorSummary ← server/src/domain/administrators.ts (issue #55)
 * - ChangeLogEntry ← server/src/domain/change-log.ts (issue #53; the
 *   journal and the card history share the shape)
 *
 * Business dates ('YYYY-MM-DD', Europe/Moscow) and the UTC ISO 8601
 * createdAt timestamp are typed as string on purpose: the calendar
 * meaning lives in formatBusinessDate, not in the type system.
 */

/**
 * The current member of GET /api/me (issue #48): captured once per
 * launch by the auth gate. The isAdmin flag decides whether the admin
 * section shows (admin/admin-access.ts) — hiding only, the API is the
 * real guard: every admin endpoint enforces the role server-side.
 */
export interface CurrentMember {
  /** Telegram user id; matches users.telegram_user_id. */
  readonly telegramUserId: number;
  /** Whether the member is an administrator (glossary: «Администратор»). */
  readonly isAdmin: boolean;
}

/** One project row of GET /api/projects, ordered by name ASC. */
export interface ProjectSummary {
  /** Technical key; never shown as a media number (decision #2). */
  readonly id: number;
  /** The unique film name (GLOSSARY.md «Проект»). */
  readonly name: string;
  /** Intake-kind, non-deleted card count of the project; «свои носители» do not count. */
  readonly receiptsCount: number;
  /**
   * Relative storage path of the newest photo of any card of the
   * project, or null when no card has one. Served from
   * GET /api/photos/... — see photo-url.ts.
   */
  readonly photoPath: string | null;
}

/** The card kind, fixed at creation (server/src/domain/receipts.ts). */
export type ReceiptKind = 'intake' | 'own_media';

/**
 * One card row of GET /api/receipts (newest first). Participants never
 * receive deleted cards; administrators see them with deletedAt set.
 */
export interface ReceiptListItem {
  readonly id: number;
  readonly kind: ReceiptKind;
  /** Reference into GET /api/media-types (the справочник). */
  readonly mediaTypeId: number;
  /** Quantity of носители in the batch; always ≥ 1. */
  readonly quantity: number;
  readonly projectId: number;
  /** Free text with customer-signed media names; always null for own_media. */
  readonly naming: string | null;
  /** Business date of the intake; null only for own_media. */
  readonly intakeDate: string | null;
  /** Telegram user id of the intake author; null only for own_media. */
  readonly intakeAuthorId: number | null;
  /** «заметка поступления». */
  readonly intakeNote: string | null;
  /** Business date of the handover; null while «в наличии». */
  readonly handoverDate: string | null;
  readonly handoverAuthorId: number | null;
  /** «заметка отдачи»; partial handover is described here. */
  readonly handoverNote: string | null;
  readonly photoPath: string | null;
  /** Technical creation timestamp, UTC ISO 8601 — not a business date. */
  readonly createdAt: string;
  /** Soft-delete stamp; non-null only for administrator viewers. */
  readonly deletedAt: string | null;
  /**
   * Display name of the card's author, resolved by the server from the
   * users directory (issue #71): `firstName (@username)` when the user
   * has a Telegram username, plain `firstName` otherwise. One label per
   * card (story 12): an intake card shows its intake author — also
   * after handover — while «свои носители» cards are born handed over
   * with no intake author, so their author is the handover author.
   */
  readonly authorName: string;
}

/** One entry of the media-types справочник (GET /api/media-types). */
export interface MediaTypeSummary {
  /** Primary key of the media type; the intake form submits this id. */
  readonly id: number;
  /** Display name, e.g. «диск» (glossary: «Носитель»). */
  readonly name: string;
}

/**
 * One card as GET /api/receipts/:id answers it (issue #50): the card
 * fields plus the two facts the admin card screen needs beyond the
 * create/edit answers — the soft-delete stamp (the «удалён» marker
 * source; participants only ever receive null because a deleted card
 * stays invisible to them, decision #3) and the display names of the
 * intake and handover authors. Mirrors ReceiptCardDetail in
 * server/src/domain/receipts.ts.
 */
export interface ReceiptCardDetail {
  readonly id: number;
  readonly kind: ReceiptKind;
  /** Reference into GET /api/media-types (the справочник). */
  readonly mediaTypeId: number;
  /** Quantity of носители in the batch; always ≥ 1. */
  readonly quantity: number;
  readonly projectId: number;
  /** Free text with customer-signed media names; always null for own_media. */
  readonly naming: string | null;
  /** Business date of the intake; null only for own_media. */
  readonly intakeDate: string | null;
  /** Telegram user id of the intake author; null only for own_media. */
  readonly intakeAuthorId: number | null;
  /** «заметка поступления». */
  readonly intakeNote: string | null;
  /** Business date of the handover; null while «в наличии». */
  readonly handoverDate: string | null;
  readonly handoverAuthorId: number | null;
  /** «заметка отдачи»; partial handover is described here. */
  readonly handoverNote: string | null;
  readonly photoPath: string | null;
  /** Technical creation timestamp, UTC ISO 8601 — not a business date. */
  readonly createdAt: string;
  /** Soft-delete stamp (UTC ISO 8601); non-null only for deleted cards the administrator reads. */
  readonly deletedAt: string | null;
  /**
   * Display name of the intake author in the users-directory format
   * (issue #71): `firstName (@username)` when the user has a Telegram
   * username, plain `firstName` otherwise. Null for «свои носители»
   * cards, which are born handed over with no intake author.
   */
  readonly intakeAuthorName: string | null;
  /** Display name of the handover author; null while the card is «в наличии». */
  readonly handoverAuthorName: string | null;
}

/**
 * The «в наличии» summary of the whole registry (decision #5). It is
 * always filter-independent: N counts cards with an intake date and no
 * handover date, M counts their distinct projects.
 */
export interface InStockCounter {
  readonly receiptsInStock: number;
  readonly projectsInStock: number;
}

/** The response body of GET /api/receipts. */
export interface ReceiptListResponse {
  readonly receipts: ReceiptListItem[];
  readonly counter: InStockCounter;
}

/**
 * The journal action, fixed by the server schema CHECK
 * (server/src/db/schema.ts change_log).
 */
export type ChangeLogAction =
  | 'created'
  | 'handed_over'
  | 'edited'
  | 'deleted'
  | 'restored'
  | 'photo_replaced';

/**
 * One entry of the change journal (glossary: «журнал изменений»),
 * mirrored from server/src/domain/change-log.ts (ChangeLogEntry):
 * the answer of GET /api/change-log (the global journal, administrators
 * only) and of GET /api/receipts/:id/log (one card's history) share
 * this shape, so the admin journal screen and the card screen's history
 * render the entries through the same reusable renderer
 * (web/src/admin/journal-entry.tsx, issue #53).
 */
export interface ChangeLogEntry {
  /** Change-log row id; also the append order across the whole journal. */
  readonly id: number;
  /** The card the entry belongs to; the rows link back to it. */
  readonly receiptId: number;
  /** When the action happened, UTC ISO 8601 instant. */
  readonly timestamp: string;
  /** Telegram user id of the member the action is attributed to. */
  readonly authorId: number;
  /**
   * Display name of the author, resolved by the server from the users
   * directory (issue #53, the issue #71 format): `firstName (@username)`
   * when the user has a Telegram username, plain `firstName` otherwise.
   */
  readonly authorName: string;
  readonly action: ChangeLogAction;
  /** Field name for 'edited'; null otherwise. */
  readonly field: string | null;
  /** «Было» — the field value before an edit; null unless a field was edited. */
  readonly oldValue: string | null;
  /** «Стало» — the field value after an edit; null unless a field was edited. */
  readonly newValue: string | null;
}

/**
 * One row of GET /api/admins (ticket #55, spec #20), ordered by
 * telegramUserId — the administrator list the «Администраторы» screen
 * manages. Mirrors AdministratorSummary in
 * server/src/domain/administrators.ts.
 */
export interface AdministratorSummary {
  /** Telegram user id; the identifier the revoke route takes. */
  readonly telegramUserId: number;
  /** Display name stored on the users row. */
  readonly firstName: string;
  /** Administrator flag; always true in this list (server contract). */
  readonly isAdmin: boolean;
}

/**
 * The delivery status of a chat notification (ticket #57) —
 * server/src/domain/system-status.ts (OutboxStatus), mirroring the
 * outbox_status_valid CHECK. The words are the domain's own terms:
 * GLOSSARY.md does not translate them, and the spec (story 21) names
 * the statuses pending / sent / failed as they are.
 */
export type OutboxStatus = 'pending' | 'sent' | 'failed';

/**
 * The chat-notification event (ticket #57) — server/src/db/schema.ts
 * (OutboxEvent): the three events the outbox carries (decision #5).
 */
export type OutboxEvent = 'intake' | 'handed_over' | 'own_media_handed_over';

/**
 * One chat notification of GET /api/system-status/notifications
 * (ticket #57): the delivery bookkeeping (status, attempts, event,
 * timestamps) plus the card reference — the receipt id to link back to
 * and the project and media-type names joined server-side so the
 * system-status screen renders without extra round trips.
 *
 * The interface extends Record<string, unknown> on purpose: the admin
 * screen renders these rows directly into an Astryx Table, whose row
 * generic requires an index signature (Astryx's documented row-type
 * pattern). It is a UI constraint, not a server field — the server
 * answer has exactly the fields below.
 */
export interface SystemStatusNotification extends Record<string, unknown> {
  readonly id: number;
  /** One of: intake, handed_over, own_media_handed_over (decision #5). */
  readonly event: OutboxEvent;
  /** One of: pending, sent, failed. */
  readonly status: OutboxStatus;
  /** Delivery attempts recorded for the row (issue #37). */
  readonly attempts: number;
  /** The card the notification belongs to; links to /admin/receipts/:receiptId. */
  readonly receiptId: number;
  /** Display name of the card's project (glossary: «Проект»). */
  readonly projectName: string;
  /** Name of the card's media type (glossary: «Носитель»). */
  readonly mediaTypeName: string;
  /** When the notification was queued, UTC ISO 8601. */
  readonly createdAt: string;
  /** When the sender delivered it, UTC ISO 8601; null while undelivered. */
  readonly sentAt: string | null;
}

/**
 * The backup mark of GET /api/system-status/backup (ticket #68, spec
 * #20, story 20) — server/src/domain/backup-mark.ts
 * (SystemStatusBackupMark). The value is the UTC ISO 8601 timestamp
 * the backup job wrote into its marker file in the data directory;
 * null is the honest «бэкапов не было» state (no file, unreadable
 * file, or corrupt content) — never an error.
 */
export interface SystemStatusBackupMark {
  /** The last successful backup instant, UTC ISO 8601; null when there is no readable mark. */
  readonly lastBackupAt: string | null;
}