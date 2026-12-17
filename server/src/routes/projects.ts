/**
 * Project routes: the read-only list (issue #39) with the receipt count and
 * thumbnail photo path the main screen shows, and the administrator-only
 * rename (issue #30) that fixes a typo across the whole project.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { asc, isNull } from 'drizzle-orm';
import { requireAdmin, requireMember } from '../auth/middleware.js';
import type { AppDatabase } from '../db/client.js';
import { renameProject, type RenamedProject } from '../domain/projects.js';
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
 * Validation schema for the project rename body (issue #30). The name is
 * required; the domain normalizes it (decision #7) and checks uniqueness.
 * Unknown fields are ignored, like on every other route.
 */
const projectRenameBodySchema = z.object({
  name: z.string().trim().min(1),
});

/** Path-params schema for the project rename route. */
const projectIdParamsSchema = z.object({
  id: z.coerce.number().int().min(1),
});

/**
 * Registers the project routes (issues #30, #39).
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
 * Reading requires an authenticated member — participants and
 * administrators alike. Renaming is administrator-only work (issue #30)
 * and lives below; creating projects stays a side effect of intake.
 *
 * @param app The Fastify instance to register the routes on.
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

  // PATCH /api/projects/:id renames a project (issue #30): administrator-
  // only, so the route composes the requireAdmin guard (403 "forbidden" for
  // participants, 401 "unauthenticated" without an identity). The rename
  // cascades to every card of the project through the project_id reference
  // and is not written to the journal — the change log covers cards only
  // (glossary: «Журнал изменений»).
  app.patch(
    '/api/projects/:id',
    { preHandler: requireAdmin },
    async (request, reply): Promise<RenamedProject> => {
      const { id } = projectIdParamsSchema.parse(request.params);
      const { name } = projectRenameBodySchema.parse(request.body ?? {});
      const renamedProject = renameProject(database, { projectId: id, name });
      return reply.status(200).send(renamedProject);
    },
  );
}