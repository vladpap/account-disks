/**
 * The role gate of the admin section (issue #48, spec #20).
 *
 * Client-side visibility only — hiding, never protection. Every admin
 * endpoint enforces the role server-side (requireAdmin, ADR 0001), so a
 * participant who bypasses the interface still gets a 403 from the API.
 * This module decides what the SPA SHOWS; it never claims safety.
 */

import type { CurrentMember } from '../api/types.js';

/**
 * Whether the member may open the admin section.
 *
 * Visible iff the member is an administrator (glossary: «Администратор»);
 * the flag comes from the initData session check — the captured
 * GET /api/me payload (the same seam the mini app authenticates with,
 * there is no separate admin login).
 *
 * @param member The current member from the session check.
 * @returns True only for administrators.
 */
export function canOpenAdminSection(member: CurrentMember): boolean {
  return member.isAdmin;
}