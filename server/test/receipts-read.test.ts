import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { ReceiptCard } from '../src/domain/receipts.js';
import { receipts, users } from '../src/db/schema.js';
import {
  FIXTURE_TIMESTAMP,
  buildIntakeForm,
  buildOwnMediaForm,
  recordIntakeCard,
  seededDiskTypeId,
  seedFixtureUser,
  seedProject,
} from './support/fixtures.js';
import { ADMINISTRATOR_MEMBER, TEST_MEMBER, withHarness } from './support/harness.js';

/**
 * The extended detail answer of GET /api/receipts/:id (issue #50): the
 * public card plus the soft-delete stamp and the two author display
 * names the admin card screen renders. Pinned here as the contract the
 * test expects — an independent definition, not an import of the domain
 * interface — so a rename of the domain type cannot quietly pass the
 * contract.
 */
interface ReceiptCardDetailBody extends ReceiptCard {
  /** Soft-delete stamp (UTC ISO 8601); null while the card is in the registry. */
  deletedAt: string | null;
  /**
   * Display name of the intake author in the users-directory format
   * (`firstName (@username)` when the user has a username, plain
   * `firstName` otherwise); null only for «свои носители» cards, which
   * are born handed over with no intake author.
   */
  intakeAuthorName: string | null;
  /** Display name of the handover author; null while the card is «в наличии». */
  handoverAuthorName: string | null;
}

/**
 * Card read (issue #24): GET /api/receipts/:id answers with the card after
 * a successful intake. Visibility follows decision #3: softly deleted cards
 * are invisible to participants and visible to administrators.
 *
 * Issue #50 extends the detail answer additively: the soft-delete stamp
 * (the «удалён» marker source of the admin card screen) and the display
 * names of the intake and handover authors (the card's «дата и автор
 * поступления / отдачи» fields). The card fields themselves stay exactly
 * the create answer's; participants keep seeing deletedAt null because a
 * deleted card stays invisible to them (404), and the role enforcement is
 * unchanged.
 */
describe('receipt read (GET /api/receipts/:id)', () => {
  it('returns the card recorded by a successful intake', async () => {
    await withHarness(async (harness) => {
      const form = buildIntakeForm({
        projectName: 'Альфа',
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 2,
      });
      const createResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });
      expect(createResponse.statusCode).toBe(201);
      const created = createResponse.json() as ReceiptCard;

      const readResponse = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts/${created.id}`,
      });

      expect(readResponse.statusCode).toBe(200);
      const detail = readResponse.json() as ReceiptCardDetailBody;
      // The card fields are exactly the create answer's ...
      expect(detail).toMatchObject(created);
      // ... plus the issue #50 extension for a live card read by its
      // author (a participant): no delete stamp, no handover yet.
      expect(detail.deletedAt).toBeNull();
      expect(detail.handoverAuthorName).toBeNull();
      // The harness seeds the member's users row without a username, so
      // the display name is the plain firstName (the formatAuthorName
      // branch without a username).
      expect(detail.intakeAuthorName).toBe('Test Member');
    });
  });

  it('answers 404 receipt_not_found for an unknown card id', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts/999',
      });

      expect(response.statusCode).toBe(404);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('receipt_not_found');
    });
  });

  it('rejects a malformed card id with a validation error', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts/not-a-number',
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('validation_failed');
    });
  });

  it('rejects an unauthenticated card read with 401', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts/1',
      });

      expect(response.statusCode).toBe(401);
      const body = response.json() as { error: { code: string } };
      expect(body.error.code).toBe('unauthenticated');
    }, { member: null });
  });

  it('hides a softly deleted card from participants', async () => {
    await withHarness(async (harness) => {
      const form = buildIntakeForm({
        projectName: 'Альфа',
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
      });
      const createResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });
      const cardId = (createResponse.json() as ReceiptCard).id;

      // Soft-delete the card (decision #3). deletedBy just references an
      // existing user; the test is about visibility, not who deleted.
      harness.database
        .update(receipts)
        .set({ deletedAt: FIXTURE_TIMESTAMP, deletedBy: TEST_MEMBER.telegramUserId })
        .where(eq(receipts.id, cardId))
        .run();

      const participantResponse = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts/${cardId}`,
      });

      expect(participantResponse.statusCode).toBe(404);
      expect((participantResponse.json() as { error: { code: string } }).error.code).toBe('receipt_not_found');
    });
  });

  it('shows a softly deleted card to an administrator', async () => {
    await withHarness(async (harness) => {
      const form = buildIntakeForm({
        projectName: 'Альфа',
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 1,
      });
      const createResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts',
        payload: form,
      });
      const cardId = (createResponse.json() as ReceiptCard).id;

      harness.database
        .update(receipts)
        .set({ deletedAt: FIXTURE_TIMESTAMP, deletedBy: ADMINISTRATOR_MEMBER.telegramUserId })
        .where(eq(receipts.id, cardId))
        .run();

      const response = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts/${cardId}`,
      });

      expect(response.statusCode).toBe(200);
      const detail = response.json() as ReceiptCardDetailBody;
      expect(detail.id).toBe(cardId);
      // Issue #50: the detail answer carries the soft-delete stamp, the
      // source of the «удалён» marker on the admin card screen.
      expect(detail.deletedAt).toBe(FIXTURE_TIMESTAMP);
    }, { member: ADMINISTRATOR_MEMBER });
  });

  it('resolves the intake and handover author display names on the detail', async () => {
    await withHarness(async (harness) => {
      // Give the administrator a Telegram username so the detail exercises
      // the `firstName (@username)` branch of the display-name format;
      // TEST_MEMBER keeps the plain-firstName branch (harness seed).
      harness.database
        .update(users)
        .set({ firstName: 'Нина', username: 'nina' })
        .where(eq(users.telegramUserId, ADMINISTRATOR_MEMBER.telegramUserId))
        .run();

      // The intake is recorded by the participant: the intake author.
      const card = await recordIntakeCard(harness, { projectName: 'Альфа' });

      // The handover is recorded by the administrator: the handover author.
      harness.setMember(ADMINISTRATOR_MEMBER);
      const handoverResponse = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${card.id}/handover`,
        payload: { handoverNote: 'забрали со съёмки' },
      });
      expect(handoverResponse.statusCode).toBe(200);

      const readResponse = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts/${card.id}`,
      });

      expect(readResponse.statusCode).toBe(200);
      const detail = readResponse.json() as ReceiptCardDetailBody;
      expect(detail.intakeAuthorName).toBe('Test Member');
      expect(detail.handoverAuthorName).toBe('Нина (@nina)');
      expect(detail.deletedAt).toBeNull();
    }, { switchableMembers: [ADMINISTRATOR_MEMBER] });
  });

  it('answers the own-media card with no intake author and the handover author', async () => {
    await withHarness(async (harness) => {
      // seedProject attributes the project to the fixture user, so the
      // fixture users row must exist first.
      seedFixtureUser(harness.database);
      const projectId = seedProject(harness.database, 'Свои носители');
      const form = buildOwnMediaForm({
        projectId,
        mediaTypeId: seededDiskTypeId(harness.database),
        quantity: 2,
      });
      const createResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: form,
      });
      expect(createResponse.statusCode).toBe(201);
      const cardId = (createResponse.json() as ReceiptCard).id;

      const readResponse = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts/${cardId}`,
      });

      expect(readResponse.statusCode).toBe(200);
      const detail = readResponse.json() as ReceiptCardDetailBody;
      // «Свои носители» are born handed over: no intake author, the
      // submitting member is the handover author.
      expect(detail.intakeAuthorName).toBeNull();
      expect(detail.handoverAuthorName).toBe('Test Member');
      expect(detail.deletedAt).toBeNull();
    });
  });
});