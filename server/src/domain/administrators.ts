/**
 * Administrator management domain operations (issue #31, spec #17 user
 * story 20).
 *
 * The administrator list (glossary: «Администратор») is owned by the API,
 * not by manual database edits: administrators list each other, promote
 * users (upserting the users row when the Telegram-integration slice has
 * not created it yet), and revoke the flag. The invariant from issue #20
 * holds here: the system always keeps at least one administrator, so
 * revoking the last remaining one is rejected inside the same transaction
 * that counts the administrators — the count and the revoke cannot race.
 */
import { asc, count, eq } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { HttpError } from '../errors.js';
import { users } from '../db/schema.js';

/** One row of the administrator list (issue #31). */
export interface AdministratorSummary {
  /** Telegram user id; the identifier the revoke route takes. */
  telegramUserId: number;
  /** Display name stored on the users row. */
  firstName: string;
  /** Administrator flag; always true in this list. */
  isAdmin: boolean;
}

/**
 * The smallest administrator count the system may keep after a revoke:
 * the issue #20 invariant «в системе всегда остаётся хотя бы один
 * администратор» forbids dropping below one, so a revoke that would bring
 * the count to this number or less is rejected.
 */
const MINIMUM_ADMINISTRATOR_COUNT = 1;

/** Command inputs for granting the administrator role (issue #31). */
export interface GrantAdministratorCommand {
  /** Telegram user id to promote; may be unknown to the users table. */
  telegramUserId: number;
  /** Display name for the users row when it has to be created. */
  firstName: string;
  /** UTC ISO 8601 timestamp for a newly created users row. */
  createdAtUtc: string;
}

/**
 * Lists every administrator (users with the administrator flag).
 *
 * @param database The database to query.
 * @returns Administrators ordered by Telegram user id, each with the
 *   telegramUserId, firstName, and isAdmin fields the API contract pins.
 */
export function listAdministrators(database: AppDatabase): AdministratorSummary[] {
  return database
    .select({
      telegramUserId: users.telegramUserId,
      firstName: users.firstName,
      isAdmin: users.isAdmin,
    })
    .from(users)
    .where(eq(users.isAdmin, true))
    .orderBy(asc(users.telegramUserId))
    .all();
}

/**
 * Grants the administrator role to a user, upserting the users row.
 *
 * The Telegram-integration slice does not exist yet, so a Telegram user id
 * may have no users row: the operation creates one (with the submitted
 * display name) when missing, sets the flag when the user exists, and does
 * nothing when the user is already an administrator (a success no-op).
 * An existing user's display name is never overwritten — granting is a
 * role change, not a profile edit.
 *
 * Identity verification note: verifying that a Telegram user id actually
 * belongs to the person behind it is the Telegram-integration slice's job
 * (spec #17, Out of Scope). Until that slice lands, grants act on trusted
 * administrator input — the submitted id is taken as it comes, without
 * checking it against Telegram.
 *
 * @param database The database to write through.
 * @param command The Telegram user id, display name for a new row, and the
 *   UTC timestamp for a new row.
 * @returns The resulting administrator summary.
 */
export function grantAdministrator(
  database: AppDatabase,
  command: GrantAdministratorCommand,
): AdministratorSummary {
  return database.transaction((tx) => {
    const existingUser = tx
      .select({ telegramUserId: users.telegramUserId, firstName: users.firstName, isAdmin: users.isAdmin })
      .from(users)
      .where(eq(users.telegramUserId, command.telegramUserId))
      .get();

    if (existingUser === undefined) {
      tx.insert(users)
        .values({
          telegramUserId: command.telegramUserId,
          firstName: command.firstName,
          username: null,
          isAdmin: true,
          createdAt: command.createdAtUtc,
        })
        .run();
      return {
        telegramUserId: command.telegramUserId,
        firstName: command.firstName,
        isAdmin: true,
      };
    }

    if (!existingUser.isAdmin) {
      tx.update(users)
        .set({ isAdmin: true })
        .where(eq(users.telegramUserId, command.telegramUserId))
        .run();
    }
    // Already an administrator: the no-op path returns the stored row as is.
    return {
      telegramUserId: existingUser.telegramUserId,
      firstName: existingUser.firstName,
      isAdmin: true,
    };
  });
}

/**
 * Revokes the administrator role from a user.
 *
 * @param database The database to write through.
 * @param telegramUserId The user to demote.
 * @throws HttpError 404 "user_not_found" when the user does not exist,
 *   409 "not_an_administrator" when the user exists without the flag,
 *   409 "last_administrator" when the user is the last remaining
 *   administrator (invariant from issue #20: the system always keeps at
 *   least one administrator). Self-revocation is allowed while at least
 *   one other administrator remains.
 */
export function revokeAdministrator(database: AppDatabase, telegramUserId: number): void {
  database.transaction((tx) => {
    const targetUser = tx
      .select({ telegramUserId: users.telegramUserId, isAdmin: users.isAdmin })
      .from(users)
      .where(eq(users.telegramUserId, telegramUserId))
      .get();
    if (targetUser === undefined) {
      throw new HttpError(404, 'user_not_found', `User ${telegramUserId} does not exist`);
    }
    if (!targetUser.isAdmin) {
      throw new HttpError(
        409,
        'not_an_administrator',
        `User ${telegramUserId} is not an administrator`,
      );
    }

    // Counted inside the same transaction as the update, so the invariant
    // cannot be raced away by a concurrent revoke (issue #20).
    const administratorCount = tx
      .select({ value: count() })
      .from(users)
      .where(eq(users.isAdmin, true))
      .get()!.value;
    if (administratorCount <= MINIMUM_ADMINISTRATOR_COUNT) {
      throw new HttpError(
        409,
        'last_administrator',
        'The system must keep at least one administrator',
      );
    }

    tx.update(users)
      .set({ isAdmin: false })
      .where(eq(users.telegramUserId, telegramUserId))
      .run();
  });
}