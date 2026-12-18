import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { ReceiptCard } from '../src/domain/receipts.js';
import { receipts, users } from '../src/db/schema.js';
import type { ReceiptListResponse } from '../src/routes/receipts.js';
import {
  FIXTURE_TIMESTAMP,
  buildIntakeForm,
  buildOwnMediaForm,
  seededDiskTypeId,
} from './support/fixtures.js';
import {
  ADMINISTRATOR_MEMBER,
  TEST_MEMBER,
  type TestHarness,
  withHarness,
} from './support/harness.js';

/**
 * Records one intake through the API and answers with the created card;
 * every list test starts from cards created the same way the product does.
 *
 * @param harness The harness the intake goes through.
 * @param projectName Name of the project the intake creates on the spot.
 * @param quantity Batch size of the intake.
 * @returns The created receipt card.
 */
async function recordIntake(harness: TestHarness, projectName: string, quantity: number): Promise<ReceiptCard> {
  const response = await harness.app.inject({
    method: 'POST',
    url: '/api/receipts',
    payload: buildIntakeForm({
      projectName,
      mediaTypeId: seededDiskTypeId(harness.database),
      quantity,
    }),
  });
  expect(response.statusCode).toBe(201);
  return response.json() as ReceiptCard;
}

/**
 * Records an intake against an existing project. A projectName intake
 * always creates a new project and a duplicate name is rejected (issue
 * #24), so a second card of the same project references it by id.
 *
 * @param harness The harness the intake goes through.
 * @param projectId The existing project to attach the intake to.
 * @param quantity Batch size of the intake.
 * @returns The created receipt card.
 */
async function recordIntakeToProject(harness: TestHarness, projectId: number, quantity: number): Promise<ReceiptCard> {
  const response = await harness.app.inject({
    method: 'POST',
    url: '/api/receipts',
    payload: buildIntakeForm({
      projectId,
      mediaTypeId: seededDiskTypeId(harness.database),
      quantity,
    }),
  });
  expect(response.statusCode).toBe(201);
  return response.json() as ReceiptCard;
}

/**
 * Stamps business dates onto a stored card, bypassing the API. Dates are
 * server-set by design, so list tests that need historic dates to filter
 * on stamp them directly, the same way visibility tests stamp deletedAt.
 *
 * @param harness The harness whose database holds the card.
 * @param cardId The card to stamp.
 * @param businessDates The intake/handover dates to write; null clears a date.
 */
function stampBusinessDates(
  harness: TestHarness,
  cardId: number,
  businessDates: { intakeDate?: string | null; handoverDate?: string | null },
): void {
  harness.database.update(receipts).set(businessDates).where(eq(receipts.id, cardId)).run();
}

/** The second member the author-name tests act as for the handover. */
const HANDOVER_MEMBER = { telegramUserId: 47110004, isAdmin: false };

/**
 * Overwrites a member's users-directory profile, bypassing the API. The
 * directory is the source of the display author name (issue #71), so tests
 * that need a distinctive profile stamp it directly, the same way
 * stampBusinessDates stamps card dates.
 *
 * @param harness The harness whose database holds the member.
 * @param telegramUserId The member whose profile to stamp.
 * @param profile The firstName/username values to write.
 */
function stampDirectoryProfile(
  harness: TestHarness,
  telegramUserId: number,
  profile: { firstName?: string; username?: string | null },
): void {
  harness.database.update(users).set(profile).where(eq(users.telegramUserId, telegramUserId)).run();
}

/**
 * Card list (issue #26): GET /api/receipts answers with the filtered card
 * list plus the «в наличии» counter. Visibility follows decision #3: softly
 * deleted cards are invisible to participants. The counter counts cards
 * «в наличии» — an intake with an intake date and no handover date — and
 * the projects they belong to; statuses come from dates, never stored.
 *
 * Every list item also carries the display author name (issue #71): the
 * intake author, or the handover author for «свои носители» cards that are
 * born handed over.
 */
describe('receipt list (GET /api/receipts)', () => {
  it('answers with an empty list and a zero counter when there are no cards', async () => {
    await withHarness(async (harness) => {
      const response = await harness.app.inject({ method: 'GET', url: '/api/receipts' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        receipts: [],
        counter: { receiptsInStock: 0, projectsInStock: 0 },
      });
    });
  });

  it('returns the recorded cards newest first with the whole-registry counter', async () => {
    await withHarness(async (harness) => {
      const alpha = await recordIntake(harness, 'Альфа', 2);
      const beta = await recordIntake(harness, 'Бета', 1);

      const response = await harness.app.inject({ method: 'GET', url: '/api/receipts' });

      expect(response.statusCode).toBe(200);
      const body = response.json() as ReceiptListResponse;
      // Newest first: the card recorded last leads the list.
      expect(body.receipts.map((card) => card.id)).toEqual([beta.id, alpha.id]);
      // The list items are the cards plus their (null) delete stamp and the
      // display author name (issue #71); every stored field is preserved,
      // so the response stays backward compatible.
      expect(body.receipts).toEqual([
        { ...beta, deletedAt: null, authorName: 'Test Member' },
        { ...alpha, deletedAt: null, authorName: 'Test Member' },
      ]);
      // Both cards are intakes «в наличии», spread over two projects.
      expect(body.counter).toEqual({ receiptsInStock: 2, projectsInStock: 2 });
    });
  });

  it('exposes the intake author display name on every card', async () => {
    await withHarness(async (harness) => {
      await recordIntake(harness, 'Альфа', 2);
      // The harness seeds the member as firstName 'Test Member' without a
      // username, so the plain firstName is the whole label.
      const response = await harness.app.inject({ method: 'GET', url: '/api/receipts' });

      expect(response.statusCode).toBe(200);
      const body = response.json() as ReceiptListResponse;
      expect(body.receipts).toHaveLength(1);
      expect(body.receipts[0]?.authorName).toBe('Test Member');
    });
  });

  it('formats the display name as firstName (@username) when the user has a username', async () => {
    await withHarness(async (harness) => {
      stampDirectoryProfile(harness, TEST_MEMBER.telegramUserId, { firstName: 'Nina', username: 'nina' });
      await recordIntake(harness, 'Альфа', 1);

      const response = await harness.app.inject({ method: 'GET', url: '/api/receipts' });

      expect(response.statusCode).toBe(200);
      const body = response.json() as ReceiptListResponse;
      expect(body.receipts[0]?.authorName).toBe('Nina (@nina)');
    });
  });

  it('shows the handover author on «свои носители» cards, which have no intake author', async () => {
    await withHarness(async (harness) => {
      // A distinctive profile proves the label resolves from the handover
      // author: own-media cards are born handed over with intakeAuthorId null.
      stampDirectoryProfile(harness, TEST_MEMBER.telegramUserId, { firstName: 'Oleg', username: 'oleg' });
      const project = await recordIntake(harness, 'Альфа', 1);
      const ownMediaResponse = await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: buildOwnMediaForm({
          projectId: project.projectId,
          mediaTypeId: seededDiskTypeId(harness.database),
          quantity: 1,
        }),
      });
      expect(ownMediaResponse.statusCode).toBe(201);
      const ownMediaCard = ownMediaResponse.json() as ReceiptCard;
      expect(ownMediaCard.intakeAuthorId).toBeNull();

      const response = await harness.app.inject({ method: 'GET', url: '/api/receipts' });

      expect(response.statusCode).toBe(200);
      const body = response.json() as ReceiptListResponse;
      const ownMediaItem = body.receipts.find((card) => card.id === ownMediaCard.id);
      expect(ownMediaItem?.authorName).toBe('Oleg (@oleg)');
    });
  });

  it('keeps the intake author label after the card is handed over', async () => {
    await withHarness(
      async (harness) => {
        // The intake is recorded by the default member; a second member with
        // a distinctive profile performs the handover, so the label proves
        // the card keeps its intake author instead of switching to the
        // handover author.
        const card = await recordIntake(harness, 'Альфа', 1);
        stampDirectoryProfile(harness, HANDOVER_MEMBER.telegramUserId, { firstName: 'Handover Person' });

        harness.setMember(HANDOVER_MEMBER);
        const handoverResponse = await harness.app.inject({
          method: 'POST',
          url: `/api/receipts/${card.id}/handover`,
          payload: {},
        });
        expect(handoverResponse.statusCode).toBe(200);

        const response = await harness.app.inject({ method: 'GET', url: '/api/receipts' });

        expect(response.statusCode).toBe(200);
        const body = response.json() as ReceiptListResponse;
        expect(body.receipts.find((item) => item.id === card.id)?.authorName).toBe('Test Member');
      },
      { switchableMembers: [HANDOVER_MEMBER] },
    );
  });

  it('filters the list by project', async () => {
    await withHarness(async (harness) => {
      const alpha = await recordIntake(harness, 'Альфа', 2);
      await recordIntake(harness, 'Бета', 1);

      const response = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts?projectId=${alpha.projectId}`,
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as ReceiptListResponse;
      expect(body.receipts.map((card) => card.id)).toEqual([alpha.id]);
    });
  });

  it('filters by the intake date range, inclusively', async () => {
    await withHarness(async (harness) => {
      const alpha = await recordIntake(harness, 'Альфа', 2);
      const beta = await recordIntake(harness, 'Бета', 1);
      stampBusinessDates(harness, alpha.id, { intakeDate: '2026-12-01' });
      stampBusinessDates(harness, beta.id, { intakeDate: '2026-12-10' });

      const inRange = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts?intakeDateFrom=2026-12-05&intakeDateTo=2026-12-12',
      });
      expect(inRange.statusCode).toBe(200);
      expect((inRange.json() as ReceiptListResponse).receipts.map((card) => card.id)).toEqual([beta.id]);

      // Both ends of the range are inclusive.
      const edgeToEdge = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts?intakeDateFrom=2026-12-01&intakeDateTo=2026-12-10',
      });
      expect((edgeToEdge.json() as ReceiptListResponse).receipts.map((card) => card.id)).toEqual([beta.id, alpha.id]);
    });
  });

  it('excludes cards without an intake date when filtering by intake dates', async () => {
    await withHarness(async (harness) => {
      const alpha = await recordIntake(harness, 'Альфа', 2);
      // «Свои носители» have no intake date (docs/data-model.md).
      await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: buildOwnMediaForm({
          projectId: alpha.projectId,
          mediaTypeId: seededDiskTypeId(harness.database),
          quantity: 1,
        }),
      });

      // A range wide enough for any real date still excludes the own-media
      // card, because its intake date is NULL.
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts?intakeDateFrom=2000-01-01&intakeDateTo=2100-01-01',
      });

      expect((response.json() as ReceiptListResponse).receipts.map((card) => card.id)).toEqual([alpha.id]);
    });
  });

  it('filters by the handover date range', async () => {
    await withHarness(async (harness) => {
      // Alpha stays «в наличии» (no handover date); beta gets a handover date.
      await recordIntake(harness, 'Альфа', 2);
      const beta = await recordIntake(harness, 'Бета', 1);
      stampBusinessDates(harness, beta.id, { handoverDate: '2026-12-15' });

      const inRange = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts?handoverDateFrom=2026-12-01&handoverDateTo=2026-12-31',
      });
      expect((inRange.json() as ReceiptListResponse).receipts.map((card) => card.id)).toEqual([beta.id]);

      // A card without a handover date drops out of the range, as does a
      // range that ends before the handover.
      const beforeHandover = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts?handoverDateFrom=2026-12-01&handoverDateTo=2026-12-14',
      });
      expect((beforeHandover.json() as ReceiptListResponse).receipts).toEqual([]);
    });
  });

  it('combines the project filter with a date range', async () => {
    await withHarness(async (harness) => {
      // Two cards of project «Альфа» — one before the range (alpha), one
      // inside it (beta) — and one card of «Бета» inside the range (gamma):
      // only the AND of project and range survives.
      const alpha = await recordIntake(harness, 'Альфа', 2);
      const beta = await recordIntakeToProject(harness, alpha.projectId, 1);
      const gamma = await recordIntake(harness, 'Бета', 1);
      stampBusinessDates(harness, alpha.id, { intakeDate: '2026-12-01' });
      stampBusinessDates(harness, beta.id, { intakeDate: '2026-12-10' });
      stampBusinessDates(harness, gamma.id, { intakeDate: '2026-12-05' });

      const combined = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts?projectId=${alpha.projectId}&intakeDateFrom=2026-12-05&intakeDateTo=2026-12-15`,
      });
      expect((combined.json() as ReceiptListResponse).receipts.map((card) => card.id)).toEqual([beta.id]);

      // A range that contains gamma (in range, wrong project) but excludes
      // alpha and beta (right project, out of range) proves the AND: neither
      // filter alone would answer empty here.
      const crossFilter = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts?projectId=${alpha.projectId}&intakeDateFrom=2026-12-04&intakeDateTo=2026-12-06`,
      });
      expect((crossFilter.json() as ReceiptListResponse).receipts).toEqual([]);
    });
  });

  it('hides a softly deleted card from participants, in the list and the counter', async () => {
    await withHarness(async (harness) => {
      const alpha = await recordIntake(harness, 'Альфа', 2);
      const beta = await recordIntake(harness, 'Бета', 1);

      // Soft-delete beta (decision #3); the test is about visibility, not
      // who deleted.
      harness.database
        .update(receipts)
        .set({ deletedAt: FIXTURE_TIMESTAMP, deletedBy: TEST_MEMBER.telegramUserId })
        .where(eq(receipts.id, beta.id))
        .run();

      const response = await harness.app.inject({ method: 'GET', url: '/api/receipts' });

      expect(response.statusCode).toBe(200);
      const body = response.json() as ReceiptListResponse;
      expect(body.receipts.map((card) => card.id)).toEqual([alpha.id]);
      // The deleted card is «удалён», not «в наличии»: the counter drops it.
      expect(body.counter).toEqual({ receiptsInStock: 1, projectsInStock: 1 });
    });
  });

  it('shows a softly deleted card to an administrator, marked', async () => {
    await withHarness(
      async (harness) => {
        const alpha = await recordIntake(harness, 'Альфа', 2);
        const beta = await recordIntake(harness, 'Бета', 1);

        harness.database
          .update(receipts)
          .set({ deletedAt: FIXTURE_TIMESTAMP, deletedBy: ADMINISTRATOR_MEMBER.telegramUserId })
          .where(eq(receipts.id, beta.id))
          .run();

        const response = await harness.app.inject({ method: 'GET', url: '/api/receipts' });

        expect(response.statusCode).toBe(200);
        const body = response.json() as ReceiptListResponse;
        expect(body.receipts.map((card) => card.id)).toEqual([beta.id, alpha.id]);
        // The deleted card carries its mark; the live one does not.
        expect(body.receipts.find((card) => card.id === beta.id)?.deletedAt).toBe(FIXTURE_TIMESTAMP);
        expect(body.receipts.find((card) => card.id === alpha.id)?.deletedAt).toBeNull();
        // «Удалён» is not «в наличии» even for an administrator.
        expect(body.counter).toEqual({ receiptsInStock: 1, projectsInStock: 1 });
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('counts only cards «в наличии»: handed-over and own-media cards do not count', async () => {
    await withHarness(async (harness) => {
      // Alpha and beta land in the same project «Альфа»; gamma is own media
      // of the same project, delta is an intake of «Бета».
      const alpha = await recordIntake(harness, 'Альфа', 2);
      const beta = await recordIntakeToProject(harness, alpha.projectId, 1);
      const handoverResponse = await harness.app.inject({
        method: 'POST',
        url: `/api/receipts/${beta.id}/handover`,
        payload: {},
      });
      expect(handoverResponse.statusCode).toBe(200);
      await harness.app.inject({
        method: 'POST',
        url: '/api/receipts/own-media',
        payload: buildOwnMediaForm({
          projectId: alpha.projectId,
          mediaTypeId: seededDiskTypeId(harness.database),
          quantity: 1,
        }),
      });
      await recordIntake(harness, 'Бета', 3);

      const response = await harness.app.inject({ method: 'GET', url: '/api/receipts' });

      const body = response.json() as ReceiptListResponse;
      // The list shows every card; the counter only «в наличии» ones:
      // alpha and delta (beta is handed over, gamma is own media).
      expect(body.receipts).toHaveLength(4);
      expect(body.counter).toEqual({ receiptsInStock: 2, projectsInStock: 2 });
    });
  });

  it('counts a project once when several of its cards are «в наличии»', async () => {
    await withHarness(async (harness) => {
      const alpha = await recordIntake(harness, 'Альфа', 2);
      await recordIntakeToProject(harness, alpha.projectId, 1);

      const response = await harness.app.inject({ method: 'GET', url: '/api/receipts' });

      const body = response.json() as ReceiptListResponse;
      expect(body.counter).toEqual({ receiptsInStock: 2, projectsInStock: 1 });
    });
  });

  it('keeps the counter whole-registry when the list is filtered', async () => {
    await withHarness(async (harness) => {
      const alpha = await recordIntake(harness, 'Альфа', 2);
      await recordIntake(harness, 'Бета', 1);

      const response = await harness.app.inject({
        method: 'GET',
        url: `/api/receipts?projectId=${alpha.projectId}`,
      });

      const body = response.json() as ReceiptListResponse;
      expect(body.receipts.map((card) => card.id)).toEqual([alpha.id]);
      // The counter is the main screen's summary (decision #5): it always
      // describes the whole registry, never the filtered list.
      expect(body.counter).toEqual({ receiptsInStock: 2, projectsInStock: 2 });
    });
  });

  it('rejects an unauthenticated card list with 401', async () => {
    await withHarness(
      async (harness) => {
        const response = await harness.app.inject({ method: 'GET', url: '/api/receipts' });

        expect(response.statusCode).toBe(401);
        expect((response.json() as { error: { code: string } }).error.code).toBe('unauthenticated');
      },
      { member: null },
    );
  });

  it('rejects malformed filter parameters with a validation error', async () => {
    await withHarness(async (harness) => {
      const nonNumericProject = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts?projectId=not-a-number',
      });
      expect(nonNumericProject.statusCode).toBe(400);
      expect((nonNumericProject.json() as { error: { code: string } }).error.code).toBe('validation_failed');

      // Date bounds must be 'YYYY-MM-DD' business dates, not arbitrary text.
      const malformedDate = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts?intakeDateFrom=17.12.2026',
      });
      expect(malformedDate.statusCode).toBe(400);
      expect((malformedDate.json() as { error: { code: string } }).error.code).toBe('validation_failed');

      const impossibleDate = await harness.app.inject({
        method: 'GET',
        url: '/api/receipts?handoverDateTo=2026-02-30',
      });
      expect(impossibleDate.statusCode).toBe(400);
      expect((impossibleDate.json() as { error: { code: string } }).error.code).toBe('validation_failed');
    });
  });
});