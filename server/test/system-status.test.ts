/**
 * System-status endpoint tests (ticket #57, spec #20, stories 20–21).
 *
 * The seam is the HTTP API on a fresh temporary database (spec #17
 * testing decisions): every test drives a real request through the
 * harness and asserts the response contract, because the outbox slice
 * is owned by the API, not by manual database edits.
 *
 * Covers: the administrator reading every outbox row with its status,
 * attempt count, event, and the card reference (project and media type
 * names joined so the screen needs no extra round trips), failed rows
 * answering first so delivery problems are visible immediately, the
 * empty state, and the role check (participants get 403). No schema
 * change is involved — the outbox table has existed since issue #12.
 */
import { describe, expect, it } from 'vitest';
import type { AppDatabase } from '../src/db/client.js';
import { outbox, receipts, type OutboxEvent, type ReceiptKind } from '../src/db/schema.js';
import type { SystemStatusNotification } from '../src/domain/system-status.js';
import { errorCodeOf } from './support/error-body.js';
import { seedFixtureUser, seededDiskTypeId, seedProject } from './support/fixtures.js';
import { ADMINISTRATOR_MEMBER, withHarness } from './support/harness.js';
import { mediaTypeIdByName } from './support/outbox-fixtures.js';

/**
 * The delivery statuses the outbox table stores (docs/data-model.md);
 * mirrored locally so the test never imports the type under test.
 */
type SeededStatus = 'pending' | 'sent' | 'failed';

/** Options of the local outbox-row seeder below. */
interface SeededOutboxRowOptions {
  /** The chat-notification event the row carries. */
  event: OutboxEvent;
  /** Project the row's receipt belongs to. */
  projectId: number;
  /** Media type of the row's receipt. */
  mediaTypeId: number;
  /** Delivery status to store on the row. */
  status: SeededStatus;
  /** Attempt count recorded on the row. */
  attempts: number;
  /** Creation stamp (UTC ISO 8601). */
  createdAt: string;
  /** Send stamp (UTC ISO 8601); null while undelivered. */
  sentAt: string | null;
}

/**
 * Inserts one receipt plus one outbox row in the requested status and
 * returns both ids.
 *
 * The sender tests seed only pending rows (test/support/outbox-fixtures.ts);
 * this test needs sent and failed rows too, so it carries its own seeder
 * rather than widening the shared helper.
 *
 * @param database The harness database to insert into.
 * @param options Event, references, and the delivery bookkeeping to store.
 * @returns The new receipt id and outbox id.
 */
function insertOutboxRowWithStatus(
  database: AppDatabase,
  options: SeededOutboxRowOptions,
): { receiptId: number; outboxId: number } {
  const kind: ReceiptKind =
    options.event === 'own_media_handed_over' ? 'own_media' : 'intake';
  const receiptRow = database
    .insert(receipts)
    .values({
      kind,
      mediaTypeId: options.mediaTypeId,
      quantity: 1,
      projectId: options.projectId,
      photoPath: null,
      createdAt: options.createdAt,
    })
    .returning({ id: receipts.id })
    .get()!;
  const outboxRow = database
    .insert(outbox)
    .values({
      event: options.event,
      receiptId: receiptRow.id,
      status: options.status,
      attempts: options.attempts,
      telegramMessageId: options.status === 'sent' ? 555 : null,
      createdAt: options.createdAt,
      sentAt: options.sentAt,
    })
    .returning({ id: outbox.id })
    .get()!;
  return { receiptId: receiptRow.id, outboxId: outboxRow.id };
}

describe('system status notifications (GET /api/system-status/notifications)', () => {
  it('answers the administrator with every outbox row: status, attempts, event, and the card reference', async () => {
    await withHarness(
      async (harness) => {
        const database = harness.database;
        seedFixtureUser(database);
        const alphaProjectId = seedProject(database, 'Альфа');
        const betaProjectId = seedProject(database, 'Бета');
        const diskTypeId = seededDiskTypeId(database);
        const ltoTypeId = mediaTypeIdByName(database, 'LTO-кассета');

        const pendingRow = insertOutboxRowWithStatus(database, {
          event: 'intake',
          projectId: alphaProjectId,
          mediaTypeId: diskTypeId,
          status: 'pending',
          attempts: 0,
          createdAt: '2026-12-17T10:00:00.000Z',
          sentAt: null,
        });
        const failedRow = insertOutboxRowWithStatus(database, {
          event: 'handed_over',
          projectId: betaProjectId,
          mediaTypeId: ltoTypeId,
          status: 'failed',
          attempts: 3,
          createdAt: '2026-12-16T09:00:00.000Z',
          sentAt: null,
        });
        const sentRow = insertOutboxRowWithStatus(database, {
          event: 'own_media_handed_over',
          projectId: alphaProjectId,
          mediaTypeId: diskTypeId,
          status: 'sent',
          attempts: 2,
          createdAt: '2026-12-15T08:00:00.000Z',
          sentAt: '2026-12-15T08:00:05.000Z',
        });

        const response = await harness.app.inject({
          method: 'GET',
          url: '/api/system-status/notifications',
        });

        expect(response.statusCode).toBe(200);
        const notifications = response.json() as SystemStatusNotification[];
        expect(notifications).toHaveLength(3);
        // Content is pinned row by row, order-independent: every row
        // carries its delivery status, attempt count, event, and the card
        // reference (receipt id plus the joined project and media-type
        // names), with the send stamp where the sender wrote one.
        expect(notifications).toEqual(
          expect.arrayContaining([
            {
              id: pendingRow.outboxId,
              event: 'intake',
              status: 'pending',
              attempts: 0,
              receiptId: pendingRow.receiptId,
              projectName: 'Альфа',
              mediaTypeName: 'диск',
              createdAt: '2026-12-17T10:00:00.000Z',
              sentAt: null,
            },
            {
              id: failedRow.outboxId,
              event: 'handed_over',
              status: 'failed',
              attempts: 3,
              receiptId: failedRow.receiptId,
              projectName: 'Бета',
              mediaTypeName: 'LTO-кассета',
              createdAt: '2026-12-16T09:00:00.000Z',
              sentAt: null,
            },
            {
              id: sentRow.outboxId,
              event: 'own_media_handed_over',
              status: 'sent',
              attempts: 2,
              receiptId: sentRow.receiptId,
              projectName: 'Альфа',
              mediaTypeName: 'диск',
              createdAt: '2026-12-15T08:00:00.000Z',
              sentAt: '2026-12-15T08:00:05.000Z',
            },
          ]),
        );
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('answers failed rows first so delivery problems are visible immediately', async () => {
    await withHarness(
      async (harness) => {
        const database = harness.database;
        seedFixtureUser(database);
        const projectId = seedProject(database, 'Альфа');
        const mediaTypeId = seededDiskTypeId(database);

        // Creation order is sent (newest), pending, failed (oldest): a
        // plain chronological answer would end with the failed row, but
        // the failed row must surface first (story 21).
        insertOutboxRowWithStatus(database, {
          event: 'intake',
          projectId,
          mediaTypeId,
          status: 'sent',
          attempts: 1,
          createdAt: '2026-12-17T10:00:00.000Z',
          sentAt: '2026-12-17T10:00:01.000Z',
        });
        insertOutboxRowWithStatus(database, {
          event: 'intake',
          projectId,
          mediaTypeId,
          status: 'pending',
          attempts: 1,
          createdAt: '2026-12-16T10:00:00.000Z',
          sentAt: null,
        });
        insertOutboxRowWithStatus(database, {
          event: 'intake',
          projectId,
          mediaTypeId,
          status: 'failed',
          attempts: 3,
          createdAt: '2026-12-15T10:00:00.000Z',
          sentAt: null,
        });

        const response = await harness.app.inject({
          method: 'GET',
          url: '/api/system-status/notifications',
        });

        expect(response.statusCode).toBe(200);
        const notifications = response.json() as SystemStatusNotification[];
        expect(notifications.map((notification) => notification.status)).toEqual([
          'failed',
          'pending',
          'sent',
        ]);
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('answers an empty list on a fresh database', async () => {
    await withHarness(
      async (harness) => {
        const response = await harness.app.inject({
          method: 'GET',
          url: '/api/system-status/notifications',
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual([]);
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('rejects a participant with 403 forbidden', async () => {
    // No member option: the harness default is the participant member.
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/system-status/notifications',
      });

      expect(response.statusCode).toBe(403);
      expect(errorCodeOf(response)).toBe('forbidden');
    });
  });
});