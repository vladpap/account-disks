# Backup (ticket #63, spec #21, decision #14)

Weekly full copy of the product's data to the firm's file server over
SFTP, retention of the 12 most recent snapshots, and a marker file the
CRM reads to show «backup от <дата>». The job is a single script,
`ops/backup/backup.sh`, scheduled by cron on the VPS. This ticket is
verified by running (a demo against a local SFTP stand-in), not by
unit tests — the ticket says the cost and change frequency of a mocked
SFTP server do not justify them.

## What is backed up, and why

One snapshot contains everything needed to rebuild the product from
scratch (the code lives in GitHub and is never backed up):

| What | Source on the VPS | Inside the snapshot |
|---|---|---|
| SQLite database | `data/disks.db` (the `./data` bind mount) | `disks.db` — a consistent copy, see below |
| Photos of receipts | `data/photos/` | `photos/` (recursive) |
| Backup marker | `data/last-backup.txt` | `last-backup.txt` (as-is) |
| Secrets and config | `/opt/account-disks/.env` (mode 600) | `env` |
| Restore baseline (ticket #64) | computed at backup time | `manifest.json` — per-table record counts + photo figures, see below |

The data directory layout is pinned by [deployment.md](deployment.md)
(`DATABASE_PATH=/data/disks.db`, `PHOTO_STORAGE_DIR=/data/photos` in
docker-compose.yml → host `./data/...`), so the backup reads exactly
what the running contour writes.

### Database consistency

The live database must never be copied mid-write. The script takes a
consistent copy first with the SQLite online backup API:
`sqlite3 <db> ".backup <tmp>"`. Why this method: the `.backup` command
produces a complete, checkpointed, self-contained database while the
contour keeps writing — no downtime, no torn pages — and it only READS
the live database, so the running contour is never affected. The
`-wal`/`-shm` companions are deliberately NOT shipped: they are not the
source of truth, and the `.backup` copy already contains everything
they would have added. This requires the `sqlite3` CLI on the VPS
(see Install).

### Snapshot naming

Snapshots are directories named by their UTC creation timestamp:
`YYYYMMDDTHHMMSSZ` (e.g. `20261218T030000Z`), directly inside the
remote base directory. Fixed width and zero-padded, so plain
lexicographic order equals chronological order — retention counts and
sorts them with that order. Retention only touches entries matching
`^[0-9]{8}T[0-9]{6}Z$`; anything else on the remote is left alone.

### Snapshot manifest (added by ticket #64)

Every snapshot also contains a small `manifest.json`: the baseline the
weekly restore-verification job ([docs/restore-check.md](restore-check.md),
ticket #64, story 19 «сверка числа записей») compares the restored
data against. It is computed at backup time from the very content that
ships — the per-table row counts come from the consistent database
copy (the same `sqlite3` copy used for `.backup`), and the photo
figures from the photos tree — so the baseline can never drift from
the snapshot.

```json
{
  "generatedAt": "2026-12-18T03:00:00.000Z",
  "snapshotName": "20261218T030000Z",
  "recordCounts": {
    "change_log": 7,
    "media_types": 4,
    "outbox": 5,
    "projects": 3,
    "receipts": 7,
    "users": 2
  },
  "photos": {
    "fileCount": 11,
    "totalBytes": 5376
  }
}
```

Contract (pinned so the restore check can parse it with plain `sed`):

- one key per line; `recordCounts` lists EVERY non-system table of the
  snapshot database (tables named `sqlite_*` are excluded), each with
  its row count at snapshot time;
- `photos.fileCount` / `photos.totalBytes` describe the snapshot's
  `photos/` tree (zero when the tree was absent at backup time);
- `snapshotName` equals the snapshot directory name — the restore
  check rejects a manifest that names a different snapshot.

Snapshots created before ticket #64 carry NO manifest. The restore
check handles them with an honest degraded mode (integrity + non-empty
core tables, logged as degraded) — see docs/restore-check.md. The
manifest adds no dependency to the backup job and no new secret.

## How the transfer works

SFTP with login + password (decision #14). Plain `sftp` cannot take a
password non-interactively, so the script uses `sshpass`:

- The password comes from the config file (`BACKUP_SFTP_PASSWORD`) or
  the environment (`SSHPASS`). It is passed to `sshpass -e` through the
  `SSHPASS` environment variable — never on the command line (where
  `ps` would show it), never hardcoded, never logged.
- Commands are fed to `sftp` through stdin, NOT with sftp's `-b` batch
  mode: `-b` forces ssh into BatchMode, which skips password
  authentication entirely (verified against a real server — the client
  then tries publickey only and fails).
- Host keys are accepted on first use (`StrictHostKeyChecking=accept-
  new`, trust-on-first-use) — the firm's file server is a fixed, known
  machine; revisit if it changes.
- Connection guards (`ConnectTimeout=30`, keepalive probes) ensure a
  dead server fails fast instead of hanging the weekly job.

## Retention: keep 12, delete older

After a successful upload, the script lists the remote base directory,
sorts the snapshot names chronologically, and deletes everything
beyond the 12 most recent (`BACKUP_RETENTION_COUNT`, named constant,
decision #14). sftp has no recursive delete (`rm` takes one file,
`rmdir` only empty directories), so each obsolete snapshot is removed
by an explicit walk: list a directory (`ls -l`), remove its files,
recurse into subdirectories, then remove emptied directories bottom-up.
A retention failure fails the whole job (see Failure semantics) — a
backup whose cleanup died should not pass silently.

## The marker file

On success, the script rewrites `last-backup.txt` directly in the data
directory: one line, UTC ISO 8601 with milliseconds, trailing newline —
e.g. `2026-12-18T03:00:00.000Z`. This is exactly the convention pinned
by [server/src/domain/backup-mark.ts](../server/src/domain/backup-mark.ts)
(ticket #68): the CRM's `GET /api/system-status/backup` reads it and
shows «backup от <дата>». A missing or corrupt marker makes the CRM
honestly show «no backups» — never an error. The marker is written
ONLY after upload and retention both succeeded, so a visible mark
always means a complete snapshot exists on the file server.

## Deliberate risks (decision #14)

- **No second copy (no 3-2-1).** The snapshot lives on exactly one
  machine: the firm's file server. A loss there loses the backups.
  Accepted deliberately in the agreed backup scheme (ticket #14,
  closed): the data is media-tracking records and photos — low
  sensitivity — and the firm agreed no encryption and no second copy.
- **No additional encryption layer.** The SFTP transport is encrypted
  by SSH by protocol — traffic on the network is not plaintext. Decision
  #14 («излишне» for this data class, agreed with the sysadmin) means
  no ADDITIONAL encryption/keys layer on top of that, and data at rest
  is unencrypted. The SFTP account's password is the only secret in the
  scheme.
- **Weekly cadence.** Up to seven days of data can be lost if the VPS
  dies right before a run. Accepted for the same low-churn reason.

These are decisions, not oversights — changing any of them is a
decision change (revisit ticket #14), not a code fix.

## Failure semantics

- Any failed step (config, tools, lock, database copy, upload, listing,
  retention, marker write) exits non-zero and prints one clear
  `ERROR:` line to stderr — cron-capturable in the backup log.
- The marker file is NOT touched on failure: the CRM keeps showing the
  previous mark (or «no backups»), which is the honest state.
- The running contour is never affected: the script only reads/copies
  the live data; the only write to the data directory is the marker
  file itself.
- Overlapping runs are excluded by a `flock` lock file
  (`/tmp/account-disks-backup.lock` by default); a second run exits
  non-zero with a lock-conflict log line.

## Install on the VPS (once)

```sh
# 1. Tools: sshpass (password SFTP), sqlite3 (consistent DB copy).
#    openssh-client (sftp) and util-linux (flock) ship with Ubuntu.
sudo apt-get install -y sshpass sqlite3

# 2. The job itself, from the repository checkout in the deployment
#    directory (docs/deployment.md: /opt/account-disks):
sudo mkdir -p /opt/account-disks/ops/backup
sudo cp ops/backup/backup.sh /opt/account-disks/ops/backup/
sudo chmod 755 /opt/account-disks/ops/backup/backup.sh

# 3. Configuration (contains the SFTP password — mode 600):
sudo cp ops/backup/backup.env.example /opt/account-disks/ops/backup/backup.env
sudo chmod 600 /opt/account-disks/ops/backup/backup.env
sudo editor /opt/account-disks/ops/backup/backup.env
#    Fill: BACKUP_SFTP_HOST, BACKUP_SFTP_USER, BACKUP_SFTP_PASSWORD,
#    BACKUP_REMOTE_DIR. Paths default to the deployment layout
#    (/opt/account-disks/data, /opt/account-disks/.env).

# 4. Create the remote base directory ONCE (the script does not create
#    the base itself; it only creates snapshot directories inside it):
sftp "$BACKUP_SFTP_USER@$BACKUP_SFTP_HOST"   # then: mkdir account-disks-backups

# 5. First run by hand, before trusting cron:
/opt/account-disks/ops/backup/backup.sh
#    Expect: a timestamped snapshot directory on the file server and a
#    fresh timestamp in /opt/account-disks/data/last-backup.txt.
```

Run the cron job as the user that can write the data directory (the
marker file lives there). If `./data` is owned by uid 1000 (the
container user, docs/deployment.md), either run the job as that user or
adjust ownership — the job never needs root.

### Schedule: cron, Sunday 03:00 server time

Crontab line (install as the job user, `crontab -e`):

```cron
# Weekly full backup to the firm's file server (ticket #63). Log: the
# line below appends all output (cron captures stdout+stderr); the job
# logs a few lines per run, so the file grows slowly — a logrotate
# entry can be added if the firm's policy requires one.
0 3 * * 0 /opt/account-disks/ops/backup/backup.sh >> /var/log/account-disks-backup.log 2>&1
```

Why cron and not a systemd timer: the VPS already runs its monitoring
on cron (the heartbeat check, spec #21 decision #16), so one mechanism
covers the box; a timer would add unit files for no benefit at this
scale. Why Sunday 03:00: the lightest load hour, the start of the week
so a failed run is noticed before the work week, and a weekly marker
matches the «backup от <дата>» CRM view. Server local time — check the
VPS timezone (`timedatectl`) when installing.

Failure visibility: a failed run leaves the CRM marker untouched (the
screen keeps the last good date) and the exit code plus the `ERROR:`
line land in `/var/log/account-disks-backup.log`. The heartbeat
monitor itself does not watch backups; since ticket #64 the weekly
restore verification covers the missed-backup case from the other
side: a backup that did not run leaves the latest snapshot stale, and
the restore check fails and alerts the technical channel (see
[docs/restore-check.md](restore-check.md)).

## Configuration contract

All variables are documented in
[ops/backup/backup.env.example](../ops/backup/backup.env.example).
Summary of required ones:

| Variable | Meaning |
|---|---|
| `BACKUP_SFTP_HOST` | The firm's file server host |
| `BACKUP_SFTP_USER` | SFTP account (chosen by the project, #14) |
| `BACKUP_SFTP_PASSWORD` | Its password (or `SSHPASS` in the environment) |
| `BACKUP_REMOTE_DIR` | Remote base directory holding snapshots (must exist) |

Optional with defaults: `BACKUP_SFTP_PORT=22`,
`BACKUP_RETENTION_COUNT=12`, `BACKUP_DATA_DIR=/opt/account-disks/data`,
`BACKUP_DATABASE_FILE`, `BACKUP_PHOTOS_DIR`,
`BACKUP_APP_ENV_FILE=/opt/account-disks/.env`,
`BACKUP_KNOWN_HOSTS_FILE`, `BACKUP_LOCK_FILE`, `BACKUP_CONFIG_FILE`.
Precedence: exported environment > config file > built-in defaults.
The config file is `source`d, not parsed: it is an operator-owned,
600-mode local file and the job is one-shot — the heartbeat check
(every-5-minutes cron) deliberately uses a whitelist parser instead;
the divergence is explained in the script comment.

## Restore

This ticket delivers the backup job only. The weekly automatic restore
check on a spare server (record-count comparison, spot-opening photos,
decision #14) is ticket **#64** — it owns the restore procedure and
its verification; do not restore from these snapshots per this
document. Manual restore for an emergency: copy the snapshot's `disks.db`,
`photos/`, and `env` back into the deployment per
[deployment.md](deployment.md), then `docker compose up -d`.