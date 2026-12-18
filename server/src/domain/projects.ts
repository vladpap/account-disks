import { and, eq, ne } from 'drizzle-orm';
import type { AppDatabase, TransactionScope } from '../db/client.js';
import { HttpError } from '../errors.js';
import { projects } from '../db/schema.js';
import { normalizeProjectName } from './project-names.js';

/**
 * Project operations (issues #24–25, #30, spec #17 «Проекты»).
 *
 * Resolution: a card references its project in one of two ways: an existing
 * project by id, or — for intake cards only — a new project by name. The
 * name is normalized (decision #7) before the uniqueness check, so a name
 * that duplicates an existing project after normalization is rejected and
 * the client must pick the existing project instead. «Свои носители» (own
 * media) reference an existing project only and never create one on the
 * spot (issue #25). Resolution runs inside the creating transaction, so
 * the check and the insert cannot interleave with another request.
 *
 * Renaming (issue #30): an administrator fixes a typo and the new name
 * applies to every card of the project at once; the operation lives here
 * because it shares the normalization and uniqueness rules of creation.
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
      // 400 follows the request-body convention (see src/errors.ts): the
      // id arrives inside the request body, so the request is malformed.
      // The path-side rename below answers the same code with 404.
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

/** Input of a project rename (issue #30). */
export interface RenameProjectCommand {
  /** Id of the project to rename. */
  projectId: number;
  /** New display name as submitted; normalized before the uniqueness check. */
  name: string;
}

/** A project after a successful rename (issue #30). */
export interface RenamedProject {
  /** Primary key of the renamed project. */
  id: number;
  /** Display name after the rename, as stored: trimmed, case kept. */
  name: string;
}

/**
 * Renames a project (issue #30, glossary: «Проект»): an administrator fixes
 * a typo and the new name applies to every card of the project at once.
 * Cards reference the project by id (receipts.project_id), so a single
 * UPDATE of the project row is the whole cascade — no card is rewritten.
 *
 * The name follows the creation rules (decision #7): the display name
 * stores the trimmed input, the normalized form (lowercase, whitespace
 * collapsed) drives the uniqueness check, which excludes the project being
 * renamed — renaming to the project's own name succeeds. The journal
 * (glossary: «Журнал изменений») covers cards only, so a rename writes no
 * change_log rows.
 *
 * @param database The database to write into.
 * @param command The project to rename and its new name.
 * @returns The renamed project.
 * @throws HttpError 404 "project_not_found" for a missing project,
 *   400 "invalid_project_name" when the name is empty after normalization,
 *   409 "duplicate_project_name" when the name duplicates another project
 *   after normalization.
 */
export function renameProject(database: AppDatabase, command: RenameProjectCommand): RenamedProject {
  return database.transaction((tx) => {
    const project = tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, command.projectId))
      .get();
    if (project === undefined) {
      // 404 follows the path convention (see src/errors.ts): the project
      // is named in the request path and does not exist. The body-side
      // resolution above answers the same code with 400.
      throw new HttpError(404, 'project_not_found', `Project ${command.projectId} does not exist`);
    }

    const normalizedName = normalizeProjectName(command.name);
    if (normalizedName === '') {
      throw new HttpError(400, 'invalid_project_name', 'Project name is empty');
    }

    const duplicate = tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.normalizedName, normalizedName), ne(projects.id, command.projectId)))
      .get();
    if (duplicate !== undefined) {
      throw new HttpError(
        409,
        'duplicate_project_name',
        `A project named "${command.name.trim()}" already exists`,
      );
    }

    const name = command.name.trim();
    tx.update(projects)
      .set({ name, normalizedName })
      .where(eq(projects.id, command.projectId))
      .run();
    return { id: project.id, name };
  });
}
