/**
 * The project list route (issue #39): a read-only GET over projects with
 * the receipt count and thumbnail photo path the main screen shows.
 */
import type { FastifyInstance } from 'fastify';
import { asc, isNull } from 'drizzle-orm';
import { requireMember } from '../auth/middleware.js';
import type { AppDatabase } from '../db/client.js';
import { projects, receipts } from '../db/schema.js';

/** One row of the project list (issue #39). */
export interface ProjectSummary {
  /** Primary key of the project; the project screen navigates by this id. */
  id: number;
  /** Display name (glossary: "Проект"). */
  name: string;
  /**
   * Number of intake cards of the project. Counts only «поступления»
   * (kind = 'intake') and excludes softly deleted cards; «свои носители»
   * are not поступления per the glossary, so they do not count either.
   */
  receiptsCount: number;
  /**
   * Relative photo path of the project thumbnail: the photo of the newest
   * non-deleted card that has one (any kind), or null when the project has
   * no card with a photo yet.
   */
  photoPath: string | null;
}

/**
 * Registers the project list route (issue #39).
 *
 * GET /api/projects answers with every project, ordered by name, carrying
 * the receipt count and the thumbnail photo path the main screen shows.
 * Both aggregates follow the registry visibility rules (decision #3):
 * softly deleted cards are invisible. The count sticks to kind = 'intake'
 * because the glossary separates «поступление» from «свои носители»; the
 * thumbnail accepts any non-deleted card photo, since a project's newest
 * picture is what represents it.
 *
 * The aggregates are computed in two queries plus in-memory grouping
 * instead of correlated SQL subqueries: Drizzle renders bare column
 * references inside sql templates without the table qualifier, so a
 * correlated `"project_id" = "id"` would silently resolve to the receipt's
 * own id. At the system's scale (one VPS, a handful of users) reading the
 * visible receipts once is cheaper to reason about than clever SQL.
 *
 * Creating and renaming projects belong to other tickets; this route is
 * read-only. Reading requires an authenticated member — participants and
 * administrators alike.
 *
 * @param app The Fastify instance to register the route on.
 * @param database The Drizzle instance to query.
 */
export function registerProjectRoutes(app: FastifyInstance, database: AppDatabase): void {
  app.get('/api/projects', { preHandler: requireMember }, async (): Promise<ProjectSummary[]> => {
    const projectRows = database
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .orderBy(asc(projects.name))
      .all();

    const visibleReceiptRows = database
      .select({
        receiptId: receipts.id,
        projectId: receipts.projectId,
        kind: receipts.kind,
        photoPath: receipts.photoPath,
        createdAt: receipts.createdAt,
      })
      .from(receipts)
      .where(isNull(receipts.deletedAt))
      .all();

    return projectRows.map((project) => {
      const projectReceipts = visibleReceiptRows.filter((receipt) => receipt.projectId === project.id);
      const receiptsCount = projectReceipts.filter((receipt) => receipt.kind === 'intake').length;
      // ISO-8601 UTC timestamps sort correctly as strings; the id breaks
      // ties when two cards share the same millisecond.
      const newestCardWithPhoto = projectReceipts
        .filter((receipt) => receipt.photoPath !== null)
        .sort(
          (left, right) =>
            right.createdAt.localeCompare(left.createdAt) || right.receiptId - left.receiptId,
        )[0];
      return {
        id: project.id,
        name: project.name,
        receiptsCount,
        photoPath: newestCardWithPhoto?.photoPath ?? null,
      };
    });
  });
}