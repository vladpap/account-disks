# Restore verification (ticket #64)

A backup that is only ever written is not proven restorable. Story 19
of spec #21 (decision #14) requires a weekly self-check on a spare
server: the LATEST snapshot is downloaded and restored for real —
record counts are compared and photos are opened selectively — and a
failed check is reported to the SAME technical channel as the
production heartbeat (the proposal of this slice; decision #14 itself
does not name the channel).

Related reading: [docs/backup.md](backup.md) (what a snapshot
contains, the manifest contract), [docs/heartbeat.md](heartbeat.md)
(the dead-man model this job mirrors), issue #64 (this ticket),
issue #21 story 19, decision #14 (issue #14, closed).

## How it works

```
cron, Sunday 05:00 (spare server)
   └── ops/restore-check/restore-check.sh
         1. find the newest snapshot on the remote        ── fail ─┐
         2. freshness: the weekly backup must have run    ── fail ─┤
         3. download disks.db, marker, manifest, photos   ── fail ─┤
         4. marker valid per backup-mark.ts convention    ── fail ─┤
         5. copy DB to a temp location, PRAGMA            ── fail ─┤
            integrity_check == ok                                  │
         6. record counts vs manifest.json (or an honest ── fail ─┤
            degraded mode for snapshots without one)               │
         7. photo baseline + selective photo opening     ── fail ─┤
         8. ping the SECOND dead-man check                <────────┘
            (ONLY when everything above passed; a failed or
            missing weekly job means no ping → the service
            emails the technical channel after its grace)
```

The script stops at the first failure, logs one clear reason, exits
non-zero, and does NOT ping — the silence is the alert, exactly the
dead-man semantics of the production heartbeat monitor (ticket #65).
The temporary download/restore area is removed on every exit path
(EXIT trap), so the spare server stays clean and no copy of the
snapshot (or of its `env` secrets — the check never downloads them)
outlives the run.

## What is verified, and why

| # | Check | Why |
|---|-------|-----|
| 1 | The newest snapshot exists and is FRESH (≤ 120 h old) | The backup job runs Sunday 03:00 and this check Sunday 05:00, so the newest snapshot should be hours old. A stale one means the weekly backup did not run or failed — verifying an old snapshot would hide exactly that failure, so staleness fails the run (configurable: `RESTORE_CHECK_MAX_SNAPSHOT_AGE_HOURS`) |
| 2 | `last-backup.txt` matches the marker convention | The snapshot must carry a valid UTC ISO 8601 marker per [server/src/domain/backup-mark.ts](../server/src/domain/backup-mark.ts); a missing or corrupt marker means the backup job did not finish a run |
| 3 | `PRAGMA integrity_check` on a restored copy | The database bytes must form a structurally sound, restorable SQLite database — the copy is made to a fresh temporary location first, so the check proves a real restore, not just a read of the downloaded file |
| 4 | Record counts vs `manifest.json` | Story 19's «сверка числа записей»: every table's restored row count must equal the baseline taken at backup time (the manifest contract is documented in [docs/backup.md](backup.md), «Snapshot manifest»). A mismatch means data loss or corruption between backup and restore |
| 5 | Photo baseline (file count + total bytes) | The same comparison for the photos tree: the snapshot's `photos/` must match the manifest's `fileCount`/`totalBytes` |
| 6 | Selective photo opening | Up to `RESTORE_CHECK_PHOTO_SAMPLE_LIMIT` files (default 5) per subdirectory — all of them when a directory is smaller — are verified to exist, to be non-empty, and to carry magic bytes matching their extension (JPEG `ffd8ff`, PNG `89504e47`; the contour stores only these two, see `server/src/routes/photos.ts`). This is the «выборочное открытие фото» of story 19: a photo that exists but cannot be opened as its format is a failed backup |
| 7 | Dead-man ping, success only | The second healthchecks.io check (below) is pinged ONLY on a fully passing run; its silence is what alerts the technical channel |

## Degraded mode for old snapshots

Snapshots created before ticket #64 carry no `manifest.json`, so no
baseline exists and the full record-count comparison is impossible.
The script then runs an honest DEGRADED mode — `PRAGMA integrity_check`
ok (check 3) plus non-zero counts on the core tables (`users`,
`projects`, `media_types`, `receipts`) — and logs loudly that the full
comparison was IMPOSSIBLE, so nobody mistakes a degraded pass for a
full one. The photo baseline check is skipped in degraded mode; photo
sampling (check 6) still runs. Once the next backup with a manifest
lands, full mode resumes automatically.

Two honest edges of the degraded mode: a system with a legitimately
EMPTY core table (e.g. zero receipts ever) fails the degraded check —
conservative by design; and the very FIRST snapshot of a fresh install
carries no `last-backup.txt` either (the marker is written after the
upload, so each snapshot ships the PREVIOUS run's mark — the #63
design), which fails check 2 until the second backup runs.

## The second dead-man check (healthchecks.io)

The production heartbeat monitor (ticket #65) already has one
healthchecks.io check for the live contour. This job adds a SECOND,
SEPARATE check — same service, same model, separate ping URL, and the
notification recipient is the SAME technical mailbox as the heartbeat
check's (story 15: technical failures go to the technical channel,
never to the accounting group).

Manual setup (once, the human steps):

1. In the same healthchecks.io account, create a new check (Simple
   schedule): Period 1 week, Grace time 2 hours.
2. In its notification settings, put the admin's TECHNICAL mailbox —
   the same one the heartbeat check uses — and confirm the test
   notification arrives.
3. Copy its ping URL (`https://hc-ping.com/<uuid>`) into
   `RESTORE_CHECK_PING_URL` in the config file on the spare server
   (mode 600). The URL is a secret: whoever holds it can complete the
   dead-man's ping and hide a failure.

## Configuration

Every value comes from an environment variable or from a config file:
`RESTORE_CHECK_CONFIG_FILE` (default: `restore-check.conf` next to the
script). Environment variables win over the config file; the file wins
over the script's built-in defaults. The config file is sourced like
the backup job's (the same credential model as #63): the SFTP password
travels through `SSHPASS` for `sshpass -e`, never on the command line,
never logged. See
[ops/restore-check/restore-check.conf.example](../ops/restore-check/restore-check.conf.example);
`ops/restore-check/.gitignore` keeps the real config out of git.

| Key | Default | Meaning |
|-----|---------|---------|
| `RESTORE_CHECK_SFTP_HOST` | — (required) | The firm's file server (the same machine the backup writes to; a READ-ONLY account is enough) |
| `RESTORE_CHECK_SFTP_USER` | — (required) | SFTP account |
| `RESTORE_CHECK_SFTP_PASSWORD` | — (required unless `SSHPASS`) | Its password (secret) |
| `RESTORE_CHECK_REMOTE_DIR` | — (required) | The snapshots base directory (`BACKUP_REMOTE_DIR` of the backup job) |
| `RESTORE_CHECK_PING_URL` | — (required) | Ping URL of the SECOND dead-man check (secret; required even though failed runs do not ping — without it no alert could ever fire) |
| `RESTORE_CHECK_SFTP_PORT` | `22` | SFTP port |
| `RESTORE_CHECK_PHOTO_SAMPLE_LIMIT` | `5` | Max photos opened per subdirectory |
| `RESTORE_CHECK_MAX_SNAPSHOT_AGE_HOURS` | `120` | Freshness limit (see check 1) |
| `RESTORE_CHECK_HTTP_TIMEOUT_SECONDS` | `10` | Curl timeout for the ping |
| `RESTORE_CHECK_KNOWN_HOSTS_FILE` | ssh default | Known-hosts file (`StrictHostKeyChecking=accept-new`, same policy as the backup job) |
| `RESTORE_CHECK_LOCK_FILE` | `/tmp/account-disks-restore-check.lock` | Lock excluding overlapping runs |

## Installation on the spare server (once)

The spare server is a free machine the project can reach separately
(decision #14, agreed scheme). It needs nothing from the production
stack — only the script, its config, and the tools:

```sh
# 1. Tools (Ubuntu): sqlite3, sshpass, openssh-client (sftp), curl,
#    util-linux (flock) — flock ships with Ubuntu.
sudo apt-get install -y sqlite3 sshpass openssh-client curl

# 2. The script, from a repository checkout on the spare server:
mkdir -p ~/account-disks-ops
cp ops/restore-check/restore-check.sh ~/account-disks-ops/
chmod 755 ~/account-disks-ops/restore-check.sh
cp ops/restore-check/restore-check.conf.example ~/account-disks-ops/restore-check.conf
chmod 600 ~/account-disks-ops/restore-check.conf
editor ~/account-disks-ops/restore-check.conf   # fill in the required keys

# 3. First run by hand, before trusting cron:
~/account-disks-ops/restore-check.sh
#    Expect: exit 0, one OK line per check, and a ping received on the
#    healthchecks.io dashboard.
```

Cron (the exact line — the redirect is the log destination):

```cron
# Weekly restore verification on the spare server (ticket #64).
0 5 * * 0 $HOME/account-disks-ops/restore-check.sh >> /var/log/account-disks-restore-check.log 2>&1
```

Why Sunday 05:00: the backup job runs Sunday 03:00 (docs/backup.md).
Two hours later, the newest snapshot on the file server is the one
just created, so the check verifies the real latest backup; if the
03:00 run FAILED, the freshness check (120 h limit) fails this run and
the technical channel is alerted — a missed backup cannot slip through.
The 2-hour gap also keeps the two weekly jobs from competing for the
file server at the same moment, and the weekly cadence matches the
backup cadence (decision #14). Server local time — check the spare
server's timezone (`timedatectl`) when installing.

## Failure semantics

- Exit codes (same convention as the heartbeat monitor): 0 = all
  checks passed and the ping was sent; 1 = a check or the ping failed
  (the reason is in the log); 2 = configuration error.
- A failed run sends NO ping. The healthchecks.io check alerts after
  its grace period (2 hours recommended) — the email reaches the same
  technical mailbox as the production heartbeat's.
- A failed or missing weekly job (spare server down, cron not
  installed, script error) shows up the same way: no ping → alert.
- The local log (`/var/log/account-disks-restore-check.log`) carries
  one timestamped line per check plus a final result line; a failed
  run looks like:

```
2026-12-20T05:00:01Z [restore-check] latest snapshot on the remote: 20261220T030000Z
2026-12-20T05:00:03Z [restore-check] database integrity: ok (restored copy at the temporary location)
2026-12-20T05:00:03Z [restore-check] ERROR: record count: table 'receipts' restored 6 rows, manifest expects 7
2026-12-20T05:00:03Z [restore-check] ERROR: record-count comparison against the manifest failed
```

- The spare server stays clean: the staging directory is removed on
  every exit path (success, failure, signal), and the snapshot's `env`
  file is never downloaded.

## Deliberate risks (decision #14)

This job does not change the backup scheme's accepted risks — it
verifies within them, and they are referenced here so nobody
"discovers" them by accident:

- **No second copy (no 3-2-1).** The snapshots live on exactly one
  machine: the firm's file server. The restore check reads from that
  same machine; a loss there loses the backups AND the verification.
  Accepted deliberately (ticket #14, closed): media-tracking data, low
  sensitivity, no encryption, no second copy.
- **No additional encryption layer.** The SFTP transport is encrypted
  by SSH by protocol; decision #14 (agreed with the sysadmin) means no
  ADDITIONAL encryption/keys layer on top, and data at rest is
  unencrypted. The SFTP password and the ping URL are the only secrets
  this job handles; both live in the 600-mode config.
- **Weekly cadence.** Up to seven days of data can be lost; the
  freshness check turns a missed backup into an alert, but a backup
  that ran and whose snapshot later corrupted stays undetected until
  the next weekly check. Accepted for the same low-churn reason.

These are decisions, not oversights — changing any of them is a
decision change (revisit ticket #14), not a code fix.

## Local demo (proving the script logic without the real servers)

The real contour (the firm's file server, the spare server, the
healthchecks.io account) does not exist yet; the logic is proven
end-to-end against local stand-ins:

1. An SFTP stand-in (a native OpenSSH server with password auth in a
   container — the same credential model the script uses; note #63's
   finding that atmoz/sftp has no arm64 image and its emulated sshd
   sandbox fails, so a plain OpenSSH container is the working local
   stand-in).
2. The REAL `ops/backup/backup.sh` against it, with a realistic data
   tree (a SQLite database with the product's tables, a photos tree
   of real JPEG/PNG files, a `.env`) → snapshots arrive WITH
   `manifest.json`.
3. `ops/restore-check/restore-check.sh` against the stand-in with
   `ops/heartbeat/local-ping-receiver.py` as the ping receiver: all
   checks pass, exactly one ping received, exit 0.
4. Failure paths, each proven to exit non-zero with NO ping and a
   clean staging area: a corrupted snapshot database (integrity
   fails), one tampered manifest count, a garbage photo (magic bytes
   fail; proven both via the byte-count baseline and via the magic
   bytes themselves), and a deleted manifest (degraded mode passes,
   logged as degraded, ping sent).

What the local demo cannot prove (honestly): the real file server's
behaviour, the healthchecks.io email delivery, and the spare server's
cron — those are the manual steps below.

## Manual steps checklist (the human steps, once)

1. **Reachable spare server.** Confirm the free spare server from the
   agreed scheme (ticket #14) and its access from the workstation.
2. **Install** the script, tools, and the 600-mode config as above.
3. **Create the second healthchecks.io check** (weekly period, ~2 h
   grace, the SAME technical mailbox as the heartbeat check) and store
   its ping URL in the config.
4. **Install the cron line** (Sunday 05:00) and run the script once by
   hand: expect exit 0 and a ping on the dashboard.
5. **Prove the alert path**: remove or pause the cron line (or point
   the config at a dead snapshot directory), wait past the grace
   period, and confirm the alert email arrives in the technical
   mailbox; then restore and confirm the pings resume. This needs the
   real service and mailbox — it cannot be faked locally.

## Files

| Path | Role |
|------|------|
| `ops/restore-check/restore-check.sh` | the weekly check script run by cron on the spare server |
| `ops/restore-check/restore-check.conf.example` | config template (placeholders only) |
| `ops/restore-check/.gitignore` | keeps the real `restore-check.conf` (secrets) out of git |
| `docs/backup.md` | the snapshot contract, incl. the `manifest.json` section |
| `docs/heartbeat.md` | the dead-man model and the first healthchecks.io check |
| `docs/restore-check.md` | this document |