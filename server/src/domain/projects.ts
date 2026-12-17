import { eq } from 'drizzle-orm';
import type { TransactionScope } from '../db/client.js';
import { HttpError } from '../errors.js';
import { projects } from '../db/schema.js';
import { normalizeProjectName } from './project-names.js';

/**
 * Project resolution for card operations (issues #24–25, spec #17 «Проекты»).
 *
 * A card references its project in one of two ways: an existing project by
 * id, or — for intake cards only — a new project by name. The name is
 * normalized (decision #7) before the uniqueness check, so a name that
 * duplicates an existing project after normalization is rejected and the
 * client must pick the existing project instead. «Свои носители» (own
 * media) reference an existing project only and never create one on the
 * spot (issue #25). Resolution runs inside the creating transaction, so
 * the check and the insert cannot interleave with another request.
 */

/** How a card form references the card's project. */
export type ProjectSelector =
  | { kind: 'existing'; projectId: number }
  | { kind: 'new'; projectName: string };

/**
 * Resolves the project a receipt card belongs to, creating it when the
 * intake form referenced a new project name.
 *
 * @param database The transaction scope to work in.
 * @param selector How the card form referenced the project; own-media
 *   operations pass the existing variant only.
 * @param authorTelegramId The authenticated member the project is attributed to.
 * @param createdAtUtc UTC ISO 8601 timestamp for a newly created project.
 * @returns The project id.
 * @throws HttpError 400 "project_not_found" for a missing existing project,
 *   400 "invalid_project_name" when the name is empty after normalization,
 *   409 "duplicate_project_name" when the name duplicates an existing
 *   project after normalization.
 */
export function resolveProjectId(
  database: TransactionScope,
  selector: ProjectSelector,
  authorTelegramId: number,
  createdAtUtc: string,
): number {
  if (selector.kind === 'existing') {
    const existingProject = database
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, selector.projectId))
      .get();
    if (existingProject === undefined) {
      throw new HttpError(400, 'project_not_found', `Project ${selector.projectId} does not exist`);
    }
    return existingProject.id;
  }

  const normalizedName = normalizeProjectName(selector.projectName);
  if (normalizedName === '') {
    throw new HttpError(400, 'invalid_project_name', 'Project name is empty');
  }

  const projectWithSameName = database
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.normalizedName, normalizedName))
    .get();
  if (projectWithSameName !== undefined) {
    throw new HttpError(
      409,
      'duplicate_project_name',
      `A project named "${selector.projectName.trim()}" already exists; pick it instead of creating a new one`,
    );
  }

  const insertResult = database
    .insert(projects)
    .values({
      name: selector.projectName.trim(),
      normalizedName,
      createdAt: createdAtUtc,
      createdBy: authorTelegramId,
    })
    .run();
  return Number(insertResult.lastInsertRowid);
}