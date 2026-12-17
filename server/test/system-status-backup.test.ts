/**
 * Backup-mark endpoint tests (ticket #68, spec #20, story 20,
 * decision #14).
 *
 * The seam is the HTTP API on a fresh temporary database AND data
 * directory (the ticket pins this): every test drives a real request
 * through the harness — the marker file is written into the harness's
 * data directory, the same directory production resolves as
 * path.dirname(DATABASE_PATH) — and asserts the response contract.
 *
 * The honest-state rule (the ticket pins this) is the heart of the
 * coverage: a missing marker file, an unreadable one, and one whose
 * content is not a UTC ISO 8601 instant all answer the same «no
 * backups» state (lastBackupAt null), never an error. The valid-mark
 * case pins the marker-file convention the backup job (spec #21) will
 * adopt: file `last-backup.txt`, content a single UTC ISO 8601 line
 * (a trailing newline tolerated).
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SystemStatusBackupMark } from '../src/domain/backup-mark.js';
import { errorCodeOf } from './support/error-body.js';
import { ADMINISTRATOR_MEMBER, withHarness } from './support/harness.js';

/**
 * The marker-file name the convention defines (ticket #68). Hardcoded
 * here on purpose: the test pins the convention independently of the
 * reader's constant, so a rename in the domain breaks this test.
 */
const BACKUP_MARK_FILE_NAME = 'last-backup.txt';

/** Writes the marker file into the harness data directory. */
function writeBackupMarkFile(dataDirectory: string, content: string): void {
  writeFileSync(path.join(dataDirectory, BACKUP_MARK_FILE_NAME), content, 'utf8');
}

describe('system status backup mark (GET /api/system-status/backup)', () => {
  it('answers the administrator with the UTC ISO 8601 mark the backup job wrote', async () => {
    await withHarness(
      async (harness) => {
        // The convention tolerates a trailing newline (a writer using
        // echo-style output); the reader trims it before answering.
        writeBackupMarkFile(harness.dataDirectory, '2026-12-17T22:45:00.000Z\n');

        const response = await harness.app.inject({
          method: 'GET',
          url: '/api/system-status/backup',
        });

        expect(response.statusCode).toBe(200);
        const body = response.json() as SystemStatusBackupMark;
        expect(body).toEqual({ lastBackupAt: '2026-12-17T22:45:00.000Z' });
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('answers the honest no-backups state when no marker file exists', async () => {
    await withHarness(
      async (harness) => {
        // No file is written: a system that never backed up answers
        // null, not an error (the ticket pins this).
        const response = await harness.app.inject({
          method: 'GET',
          url: '/api/system-status/backup',
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ lastBackupAt: null });
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('answers the honest no-backups state when the marker content is corrupt', async () => {
    await withHarness(
      async (harness) => {
        writeBackupMarkFile(harness.dataDirectory, 'не дата вовсе\n');

        const response = await harness.app.inject({
          method: 'GET',
          url: '/api/system-status/backup',
        });

        // Corrupt content is the same honest state as no backup at
        // all — never a 500, never the raw file text.
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ lastBackupAt: null });
      },
      { member: ADMINISTRATOR_MEMBER },
    );
  });

  it('rejects a participant with 403 forbidden', async () => {
    // No member option: the harness default is the participant member.
    await withHarness(async (harness) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/system-status/backup',
      });

      expect(response.statusCode).toBe(403);
      expect(errorCodeOf(response)).toBe('forbidden');
    });
  });
});