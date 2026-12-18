# System acceptance checklist: infrastructure contour (spec #21, ticket #67)

System-level (infrastructure) acceptance of the whole product: deploy,
logs, monitoring, backups, restore verification, test contour, and the
story-21 guarantee that the production contour stays empty and silent
until acceptance passes. Composed by the implementing agent per ticket
#67 and decision #15 (map #8), derived from decisions #3 (rights,
administrators, change log), #5 (notifications and the in-stock view),
#7 (duplicates and input behavior), #12 (data schema), #14 (backup
scheme), #15 (test bar, test contour, acceptance), #16 (logging and
monitoring), #17 (backend core), #18 (Telegram integration), #19
(mini app) and #20 (admin web CRM) — the full audit is in §10.

Scope boundary: this checklist is INFRASTRUCTURE-level. It does not
duplicate the product functionality checks — those live in the three
product-contour checklists, which the user runs inside the test-contour
phase (§8, item T4):

- [acceptance-telegram-contour.md](acceptance-telegram-contour.md) —
  spec #18 (Telegram integration);
- [acceptance-mini-app-contour.md](acceptance-mini-app-contour.md) —
  spec #19 (participant mini app);
- [acceptance-admin-crm-contour.md](acceptance-admin-crm-contour.md) —
  spec #20 (admin web CRM).

The user passes this checklist personally on the test contour
(decision #15). The production contour stays empty and silent until
acceptance passes; go-live means acceptance done and is a separate
procedure: [go-live.md](go-live.md).

Terminology follows `GLOSSARY.md` throughout. Russian UI strings and
group names are quoted verbatim as they appear.

## Current state (honest)

The VPS, the firm's file server, the spare server, and the
healthchecks.io account do not exist yet; the production bot and the
test contour are not provisioned. Every step below is written to be
executable and verifiable the moment that real infrastructure exists —
each cites the document, script, endpoint, or command that performs it.
What remains manual for the user is listed plainly in §11 (precedent:
ticket #47 stayed open for exactly this reason — acceptance criteria 3
and 4 of ticket #67 are user actions on real infrastructure).

Automated coverage already proves most behavior at the API level (at
this tip: 86 test files / 748 tests — server 38 files / 371 tests, web
48 files / 377 tests; no real Telegram, no real time — decision #15).
This acceptance verifies the same product on real infrastructure and,
on top of it, everything the product checklists do not cover: the
stack, the pipeline, the logs, the monitor, the backups, the restore
check, and the silence guarantee.

## 1. Run order and the one shared resource

Run the sections in this order; later items assume the state earlier
ones create:

| Phase | Sections | Production stack state |
| ----- | -------- | ---------------------- |
| 1 | §3 deploy | up |
| 2 | §4 logs | up |
| 3 | §5 monitoring | up; PAUSE the healthchecks.io check before phase 4 (planned maintenance) |
| 4 | §6 backups, §7 restore check | down (`docker compose down` in `/opt/account-disks`; data survives) |
| 5 | §8 test contour + product acceptance, §9 silence guarantee | down (ports 80/443 belong to the test Caddy) |

The one shared resource is the 80/443 ports: Let's Encrypt issuance
needs them, so the test Caddy binds them by default, and the production
Caddy must not compete (docs/test-contour.md, «Isolation»). During the
test-contour phase the production stack stays down; the heartbeat check
is paused for the duration (docs/heartbeat.md: «During planned
maintenance, pause the check on the service instead of letting it
page») and resumed at go-live (go-live.md §5). The production contour
during acceptance is silent by construction anyway (§9): its database
holds only the seed rows, its outbox is empty, and the bot never
posts what it never queued.

## 2. Prerequisites (what must exist before item 1)

- A VPS: clean Ubuntu 22.04 or 24.04, 2–4 GB RAM, root SSH access, and
  a domain they control with the ability to add an A record for a
  second-level subdomain (docs/vps-first-setup.md, «Required access
  and materials»; spec #21).
- The production Telegram bot (created via @BotFather) and the
  production group «Учет материалов Ника Диджитал» with the bot added
  as ADMINISTRATOR (`getChatMember` only works for bots with admin
  rights; spec #18 Further Notes). The group chat id and the bot token
  go into the production `.env` at first setup (docs/vps-first-setup.md).
- The firm's file server with an SFTP account for the project, chosen
  during setup (decision #14, agreed scheme; docs/backup.md).
- A reachable spare server for the weekly restore check (decision #14,
  agreed scheme; docs/restore-check.md, «Manual steps checklist»).
- A healthchecks.io account (free Hobbyist plan suffices — up to 20
  checks; docs/heartbeat.md, «Service choice»).
- GitHub repository access: rights to set Actions secrets and to
  manage the ruleset protecting main (docs/deployment.md, «CD secrets
  contract»; D8 — the protection is a GitHub ruleset, already
  configured: PR-required + `verify` check + no force-push/deletion).
- Network note: the human steps that touch the Telegram API (the
  test-contour wizard queries it for the group id) need the Telegram
  API reachable — on a workstation without it, the API black-holes the
  calls (global environment convention).

## 3. Production deploy (decision #13; spec #21 stories 1–9)

All items in this section run with the production stack up. The stack
itself is the one-time manual setup plus the CD pipeline; nothing here
is automated into CI on purpose (decision #13).

- [ ] **D1. First-time VPS setup, done manually once (story 9;
      decision #13).** Steps: run the wizard per docs/vps-first-setup.md:
      `scp ops/vps-setup/vps-setup-wizard.sh root@VPS:/root/` then
      `bash /root/vps-setup-wizard.sh` (or `--dry-run` for the plan
      first). It walks the eight steps: server check, deployment user,
      Docker, directories (`/opt/account-disks/data` owned by
      `1000:1000`), deployment files, `.env` at mode 600, DNS check,
      and prints the first-start commands (the wizard never starts the
      stack itself). Expected: `/opt/account-disks` holds
      `docker-compose.yml`, `Caddyfile`, `.env` (mode 600, owned by the
      deployment user) with `TELEGRAM_BOT_TOKEN`,
      `TELEGRAM_GROUP_CHAT_ID`, `APP_DOMAIN`, and `ADMIN_TELEGRAM_ID`
      set BEFORE the very first start (the first-admin seed is one-shot,
      server/src/db/seed.ts). Verify the mode:
      `stat -c '%a' /opt/account-disks/.env` → `600`.
- [ ] **D2. CD pipeline first run: push to main deploys (story 1;
      decision #13).** Steps: (a) create the four GitHub secrets per
      docs/deployment.md «CD secrets contract»: `DEPLOY_SSH_KEY`,
      `DEPLOY_HOST`, `DEPLOY_USER`, optional `DEPLOY_SSH_PORT`;
      (b) push a commit to main; (c) watch the workflow
      (.github/workflows/ci.yml): `verify` → `build-and-push` →
      `deploy`. Expected: the build publishes `sha-<first 7 chars>` +
      `latest` to `ghcr.io/vladpap/account-disks/app`; the deploy job
      SSHes to the VPS, runs `ops/deploy/deploy.sh` (`docker compose
      pull` → `up -d --no-build --pull never` → waits for `/healthz`,
      12 attempts × 5 s), and writes the marker
      `/opt/account-disks/DEPLOYED_IMAGE_TAG`. Verify on the VPS:
      `cat /opt/account-disks/DEPLOYED_IMAGE_TAG` → the new tag;
      `curl -i https://<APP_DOMAIN>/healthz` → 200. Honest note (owner
      decision, no push yet): the workflow has never run on GitHub —
      the repo has no pushes yet; D2 itself is the first real
      verification, and the ruleset protecting main already requires
      the `verify` check (docs/deployment.md, «Verification status»).
- [ ] **D3. Migrations and seeds applied at startup, forward only
      (story 5; decision #13).** Steps: after D2, inspect the startup
      logs (`docker compose logs app` — the server applies pending
      drizzle migrations itself before serving, Dockerfile CMD) and the
      seeded data. Expected: the four seeded media types exist —
      `GET /api/media-types` with the admin's `initData` header
      (construct per the precedent runbook
      docs/acceptance-telegram-contour.md §4) → «диск», «LTO-кассета»,
      «HDCAM-кассета», «DVD»; the first administrator exists
      (`ADMIN_TELEGRAM_ID` in `users` with `is_admin`). Or, once the
      `sqlite3` CLI is on the VPS (§6 B1 installs it):
      `sqlite3 /opt/account-disks/data/disks.db "SELECT name FROM media_types;"`
      → the four types. There is no separate migration step and the VPS
      never migrates by hand (docs/deployment.md, «Migrations and the
      deploy order»). Migrations run FORWARD ONLY; a database rollback
      means restoring a backup (docs/backup.md, «Restore»), never
      re-running an old image against a newer schema (decision #13).
- [ ] **D4. Data lives in the bind mount and survives deploys (story
      6).** Steps: check the host paths after D2; then
      `docker compose down && docker compose up -d` in
      `/opt/account-disks`. Expected: `./data/disks.db` (plus `-wal` /
      `-shm` companions) and the `photos/` tree exist on the HOST under
      `/opt/account-disks/data` (the `./data:/data` mount in
      docker-compose.yml) and survive the recreation — the same file,
      the same photos. Only Caddy's certificate state lives in named
      volumes (docs/deployment.md, «Daily operations»).
- [ ] **D5. GHCR keeps the 5 newest tags (story 7; decision #13).**
      Steps: read the package versions:
      `gh api 'users/vladpap/packages/container/account-disks%2Fapp/versions?per_page=100' --jq '.[] | [.id, .created_at, (.metadata.container.tags | join(","))] | @tsv'`
      (docs/deployment.md, «Rollback»). Expected: at most 5 versions;
      after the 6th push to main, `ops/deploy/ghcr-retention.sh` (run
      by the build job) deletes the oldest; the newest version always
      carries `latest`. On the first runs (≤ 5 versions) retention
      deletes nothing — that is correct, not a defect.
- [ ] **D6. Rollback = deploy the previous tag, in minutes (story 4;
      decision #13).** Steps: find an older `sha-<...>` tag (D5's
      command); then either GitHub UI: Actions → CI → Run workflow →
      branch `main` → `image_tag` = that tag, or manually on the VPS:
      `IMAGE_TAG=sha-<...> bash ~/account-disks-deploy.sh` (docs/
      deployment.md, «Rollback»). Expected: the old version runs —
      `docker compose ps` shows the old tag,
      `cat /opt/account-disks/DEPLOYED_IMAGE_TAG` matches,
      `curl https://<APP_DOMAIN>/healthz` → 200. A nonsense tag fails
      loudly at `docker compose pull` and the job goes red. Note the
      caution in docs/deployment.md: a bare `docker compose pull && up
      -d` after a rollback would move the stack back to `latest` —
      always roll back with the tag parameter.
- [ ] **D7. Secrets contract: key in GitHub Secrets, `.env` at 600
      (story 8; decisions #13, #16).** Steps: inspect the VPS file and
      the workflow. Expected: `DEPLOY_SSH_KEY` lives in GitHub Secrets
      (never in the repository); `/opt/account-disks/.env` is mode 600,
      owned by the deployment user; the workflow never reads or writes
      the VPS `.env` (docs/deployment.md, «CD secrets contract» notes);
      `IMAGE_TAG` reaches the stack through the deploy command's
      environment, never by editing the file.
- [ ] **D8. main is protected: merge only through a green PR (stories
      2–3; decision #13).** Steps: (a) the protection is already
      configured as a GitHub RULESET on main (not classic branch
      protection): a pull request is required before merging (0
      approving reviews — a solo owner cannot approve their own PR;
      the spec asks for PR + green checks, not reviews), the `verify`
      status check is required (ticket #60; the job id `verify` is the
      required check — .github/workflows/ci.yml header,
      docs/deployment.md pipeline table), force pushes and branch
      deletion are blocked, and enforcement applies to everyone
      including admins. Verify in GitHub Settings → Rules → Rulesets;
      (b) open a test PR that fails the checks (e.g. a type error) and
      try to merge; (c) open a clean PR and merge it. Expected: (b) the
      merge is BLOCKED while `verify` is red — a direct push to main is
      rejected (even for the admin); (c) the merge runs verify →
      build-and-push → deploy. This protection rule is the one-time
      manual GitHub configuration behind story 3; the workflow side is
      delivered by ticket #60.

## 4. Logs (decision #16; spec #21 stories 10–11)

- [ ] **L1. JSON lines on stdout (story 10).** Steps: make a few
      requests (`curl https://<APP_DOMAIN>/health`), then
      `docker compose logs --tail 20 app`. Expected: every line is a
      JSON object (pino), including one line per HTTP request (method,
      path, status, duration — decision #16).
- [ ] **L2. Docker rotation 10 МБ × 5 on both services (story 10;
      decision #16).** Steps:
      `docker inspect $(docker compose ps -q app) --format '{{json .HostConfig.LogConfig}}'`
      and the same for the `caddy` container (the command is in
      docs/deployment.md, «Local demo»). Expected: driver `json-file`,
      `max-size: 10m`, `max-file: 5` — the disk stays bounded. Read the
      logs only through `docker compose logs` (the raw rotated files
      under /var/lib/docker are an implementation detail —
      docs/deployment.md, «Daily operations»).
- [ ] **L3. Logs readable with `docker compose logs` (story 10).**
      Steps: `docker compose logs --since 10m app` and
      `docker compose logs -f app` (docs/deployment.md, «Daily
      operations»). Expected: the requested window streams as JSON.
- [ ] **L4. The redaction contract: no token, no `initData` (story 11;
      decision #16).** Steps:
      `docker compose logs app | grep -c "<TELEGRAM_BOT_TOKEN value>"`
      and `docker compose logs app | grep -c "hash="`. Expected: both
      return `0` — the bot token and the `initData` signature/content
      never appear in the logs (pino redact; re-checked on the real
      contour exactly as in the precedent runbook
      docs/acceptance-telegram-contour.md §5E). `user.id` may appear
      (decision #16).

## 5. Monitoring (decision #16; spec #21 stories 12–15)

- [ ] **M1. The `/healthz` liveness contract (story 13; decision
      #16).** Steps: `curl -i https://<APP_DOMAIN>/healthz`. Expected:
      200 with body `{"status":"ok","checks":{"database":"ok","sender":"ok"}}`
      (server/src/routes/healthz.ts). The 503 contract — 503 with a
      body naming the failed subsystem (`database: unreachable` or
      `sender: silent`, the sender being silent STRICTLY MORE than 10
      minutes, `SENDER_SILENCE_LIMIT_MS`) — is proven by the
      integration tests (server/test/healthz.test.ts) and observed
      through the monitor's log in the failure paths below; forcing a
      live 503 on a healthy contour would mean breaking the contour, so
      the real-contour check is the 200 path plus the monitor reading
      it (docs/heartbeat.md, check 2). An idle contour stays 200: the
      sender ticks about every second even with an empty outbox
      (server/src/telegram/outbox-sender.ts), so the empty production
      contour during acceptance never false-alarms (§9).
- [ ] **M2. Heartbeat cron installed (story 12; decision #16).**
      Steps: per docs/heartbeat.md «Installation on the VPS»:
      `chmod +x ops/heartbeat/heartbeat-check.sh` in
      `/opt/account-disks`; `cp ops/heartbeat/heartbeat.conf.example
      ops/heartbeat/heartbeat.conf`; `chmod 600`; fill
      `HEARTBEAT_PING_URL` (the secret from M3's service check) and
      `HEARTBEAT_HEALTHZ_URL=https://<APP_DOMAIN>/healthz`; install the
      crontab line `*/5 * * * * /opt/account-disks/ops/heartbeat/heartbeat-check.sh
      >> /var/log/account-disks-heartbeat.log 2>&1`. Expected: the
      script and the 600-mode config are in place; the container name
      check uses the default `account-disks-app-1` (verify with
      `docker compose ps`).
- [ ] **M3. A healthy run pings; the service sees it (story 12).**
      Steps: create the healthchecks.io check first (Manual setup
      checklist step 1: Simple schedule, Period 5 minutes, Grace time
      10 minutes); run
      `/opt/account-disks/ops/heartbeat/heartbeat-check.sh` by hand.
      Expected: exit 0, `[heartbeat]` log lines for container /
      healthz / disk, and a received ping on the healthchecks.io
      dashboard (docs/heartbeat.md).
- [ ] **M4. The disk threshold is a failure signal (story 14; decision
      #16).** Steps: honest fire test per docs/heartbeat.md «Local
      demo» step 5: run the script with
      `HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT=1` (any real usage ≥ 1%
      fails). Expected: the disk check FAILs, NO ping is sent, exit 1,
      the reason is logged. The production setting stays `90`
      (`HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT`, the default) — a disk
      at or above 90% is a failure signal even while the app runs.
- [ ] **M5. The alert path: lost ping → email in the technical channel
      (story 15; decision #16).** Steps: per docs/heartbeat.md «Manual
      setup checklist» step 5: `docker compose stop app` in
      `/opt/account-disks`, wait past the grace period (roughly 10–15
      minutes), then `docker compose start app`. Expected: the cron run
      logs an `[heartbeat] ERROR: container: ...` line and sends NO
      ping; the external service
      emails the admin's TECHNICAL mailbox after its grace; after the
      restart the pings resume. This step needs the real service and
      the real mailbox — it cannot be faked locally, and no email is
      simulated anywhere in the repository.
- [ ] **M6. The technical channel is separate from the accounting group
      (story 15; decision #16).** Steps: in the healthchecks.io check's
      notification settings, the recipient is the admin's SEPARATE
      TECHNICAL mailbox — confirm the service's test notification
      arrives there (docs/heartbeat.md, «Manual setup checklist» step
      2). Expected: technical alerts (container down, disk full, bot
      silent) reach the technical mailbox ONLY; the monitor script
      sends nothing to Telegram by construction (docs/heartbeat.md,
      «Technical channel vs. accounting group») — the accounting group
      «Учет материалов Ника Диджитал» never receives a technical alert.

## 6. Backups (decision #14; spec #21 stories 16–17)

The backup job copies the production data (consistent DB copy via
`sqlite3 .backup`, the photos tree, the deployment `.env`) plus a
`manifest.json` baseline to the firm's file server over SFTP, weekly,
keeping the 12 most recent snapshots. Install and run with the
production stack either up or down — the job only reads/copies files
(docs/backup.md, «Failure semantics»).

- [ ] **B1. Install the backup job (story 16; decision #14).** Steps:
      per docs/backup.md «Install on the VPS»:
      `sudo apt-get install -y sshpass sqlite3`; copy
      `ops/backup/backup.sh` to `/opt/account-disks/ops/backup/`
      (mode 755); copy `ops/backup/backup.env.example` to
      `backup.env` at mode 600 and fill `BACKUP_SFTP_HOST`,
      `BACKUP_SFTP_USER`, `BACKUP_SFTP_PASSWORD`, `BACKUP_REMOTE_DIR`
      (the password travels through `SSHPASS` for `sshpass -e`, never
      on the command line, never logged); create the remote base
      directory ONCE via `sftp` (the script creates only snapshot
      directories inside it). Expected: the tools, the script, and the
      600-mode config are in place; the remote base directory exists.
- [ ] **B2. First manual runs: real snapshots on the file server
      (story 16; decision #14).** Steps: run
      `/opt/account-disks/ops/backup/backup.sh` by hand TWICE (the
      second run ships the marker the first run wrote — a snapshot
      carries the PREVIOUS run's `last-backup.txt`, the #63 design,
      docs/restore-check.md «Degraded mode»). Inspect the remote via
      `sftp`: snapshot directories named `YYYYMMDDTHHMMSSZ`, each
      containing `disks.db`, `photos/`, `env`, `manifest.json` (and
      `last-backup.txt` in the second one). Check the local marker:
      `cat /opt/account-disks/data/last-backup.txt` → one line, UTC
      ISO 8601 with milliseconds (e.g. `2026-12-18T03:00:00.000Z`),
      the convention pinned by server/src/domain/backup-mark.ts.
      Expected: two complete snapshots exist on the firm's file server;
      the marker is fresh; the manifest's `recordCounts` match the
      seeded database (media_types 4, users 1 — the seed rows) and
      `snapshotName` equals the snapshot directory.
- [ ] **B3. Retention keeps 12, deletes older (story 17; decision
      #14).** Steps: the production setting is
      `BACKUP_RETENTION_COUNT=12` (the default, docs/backup.md «Retention»).
      Honest live test of the deletion behavior: temporarily set
      `BACKUP_RETENTION_COUNT=2` in `backup.env`, run the script two
      more times, list the remote (`sftp` → `ls`): expected — exactly
      the 2 newest snapshot directories remain, everything older is
      removed (retention only touches entries matching
      `^[0-9]{8}T[0-9]{6}Z$`); then restore `BACKUP_RETENTION_COUNT=12`.
      A retention failure fails the whole job — a backup whose cleanup
      died does not pass silently.
- [ ] **B4. The weekly schedule is installed (decision #14: раз в
      неделю, ночь воскресенья).** Steps: check the VPS timezone
      (`timedatectl`), then install the crontab line from
      docs/backup.md: `0 3 * * 0 /opt/account-disks/ops/backup/backup.sh
      >> /var/log/account-disks-backup.log 2>&1`. Expected: `crontab -l`
      shows the line; a failed future run leaves the CRM marker
      untouched and lands an `ERROR:` line in
      `/var/log/account-disks-backup.log`.

## 7. Restore verification (decision #14; spec #21 story 19)

A backup that is only ever written is not proven restorable. The
weekly check runs on the SPARE server: it restores the LATEST snapshot
for real — integrity, record counts vs the manifest, photo baseline,
selective photo opening — and pings a SECOND dead-man check only on a
fully passing run; silence is the alert (docs/restore-check.md).

- [ ] **R1. Install on the spare server (story 19; decision #14).**
      Steps: per docs/restore-check.md «Installation on the spare
      server»: `sudo apt-get install -y sqlite3 sshpass openssh-client
      curl`; copy `ops/restore-check/restore-check.sh` to
      `~/account-disks-ops/` (mode 755); copy
      `restore-check.conf.example` to `restore-check.conf` at mode 600
      and fill the required keys (`RESTORE_CHECK_SFTP_HOST`,
      `RESTORE_CHECK_SFTP_USER`, `RESTORE_CHECK_SFTP_PASSWORD`,
      `RESTORE_CHECK_REMOTE_DIR` — the same snapshots directory as
      `BACKUP_REMOTE_DIR`; `RESTORE_CHECK_PING_URL` from R2). A
      READ-ONLY SFTP account is enough. Expected: the script and the
      600-mode config are in place; the check never downloads the
      snapshot's `env` (no secrets leave the file server).
- [ ] **R2. The second dead-man check, same technical mailbox (story
      19 + the slice proposal; decision #14).** Steps: per
      docs/restore-check.md «The second dead-man check»: create a new
      healthchecks.io check (Simple schedule: Period 1 week, Grace
      time 2 hours); set its notification recipient to the SAME
      technical mailbox as the heartbeat check (M6); confirm the test
      notification arrives; copy its ping URL into
      `RESTORE_CHECK_PING_URL`. Expected: a second, separate check
      exists; a failed or missing restore check alerts the technical
      channel — never the accounting group.
- [ ] **R3. First run: a real restore passes every check (story 19;
      decision #14).** Steps: run
      `~/account-disks-ops/restore-check.sh` by hand on the spare
      server. Expected: exit 0, one `OK` line per check, and a ping on
      the dashboard: the newest snapshot is FRESH (≤ 120 h — B2 just
      created it); its marker is valid; `PRAGMA integrity_check` on a
      RESTORED copy is ok; every table's record count equals the
      manifest baseline («сверка числа записей», story 19); the photos
      baseline matches. Honest note for this phase: the production
      snapshot has no photos yet, so the photo-opening check
      («выборочное открытие фото») passes vacuously — its non-vacuous
      proof on real photos comes from the test-contour snapshot in T5
      (or from the first production backup that contains photos); the
      magic-bytes logic itself is proven by ticket #64's local demo
      (docs/restore-check.md, «Local demo»).
- [ ] **R4. The alert path: a failed check emails the technical channel
      (story 19; decision #14).** Steps: per docs/restore-check.md
      «Manual steps checklist» step 5: point the config at a dead
      snapshot directory (or pause the cron line), run the script
      (expected: non-zero exit, a clear `ERROR:` line in
      `/var/log/account-disks-restore-check.log`, NO ping), wait past
      the 2-hour grace, and confirm the alert email arrives in the
      technical mailbox; then restore the config and confirm the pings
      resume. This needs the real service and mailbox — it cannot be
      faked locally. Afterwards install the cron line
      `0 5 * * 0 $HOME/account-disks-ops/restore-check.sh >> /var/log/account-disks-restore-check.log
      2>&1` (docs/restore-check.md).

## 8. Test contour and product acceptance (decision #15; spec #21
stories 20–21)

Before this phase: stop the production stack (`docker compose down` in
`/opt/account-disks` — the 80/443 ports and data survive per
docs/test-contour.md; data survives). The pause of the heartbeat check
from §1 stays in effect until go-live.

- [ ] **T1. Set up the test contour with the wizard (story 20;
      decision #15).** Steps: per docs/test-contour.md «Manual steps:
      the wizard»: `bash ops/test-contour/setup-test-contour.sh` on the
      VPS (or `--dry-run` for the plan). It walks every human step:
      prepare `/opt/account-disks-test` (directories, uid 1000 on
      `data-test/`); create the SECOND bot in @BotFather and capture
      its token (decision #15: never the production token); create the
      test group; make the bot its administrator; find the group chat
      id; capture the user's Telegram id as the first administrator;
      choose the test subdomain and point its DNS record at the VPS;
      register the mini app for the test bot (BotFather `/newapp`, URL
      = the test subdomain) and pin its `t.me/<bot>/<app>` link in the
      test group; copy the compose files and write `.env` at mode 600.
      Expected: `/opt/account-disks-test` holds `docker-compose.test.yml`,
      `Caddyfile.test`, `.env` (mode 600), `data-test/`; the wizard
      never starts the stack.
- [ ] **T2. Isolation is by construction (story 20; decision #15).**
      Steps: verify the separation per docs/test-contour.md «Isolation»
      and its local-demo commands: `docker compose -f
      docker-compose.test.yml -p account-disks-test ps` lists ONLY test
      containers; the test `.env` carries the second bot token and the
      test group id (check with the `docker inspect ... TELEGRAM_BOT_TOKEN`
      command from «Proving isolation locally»); `./data-test` resolves
      inside the test directory; the test subdomain has its own DNS
      record and certificate store. Expected: no test-contour command
      can reach a production path, and no production credential exists
      in the test contour.
- [ ] **T3. Start the test stack and verify the contour (story 20).**
      Steps: `cd /opt/account-disks-test && docker compose -f
      docker-compose.test.yml -p account-disks-test up -d`, then
      `curl -i https://<TEST_APP_DOMAIN>/health` and `/healthz` (the
      test-contour demo uses the same endpoints, docs/test-contour.md
      «Local demo»). Expected: both containers Up; `/health` → 200
      `{"status":"ok"}`; `/healthz` → 200; the SPA is served
      (`curl -si https://<TEST_APP_DOMAIN>/ | head -1` → 200); log
      rotation is the same as production (json-file 10m × 5).
- [ ] **T4. Run the three product-contour checklists here (decision
      #15: приёмку проходит пользователь сам).** Steps: the user runs,
      personally and in order, on this contour:
      1. docs/acceptance-telegram-contour.md §5 (spec #18 —
         authentication, notifications, data rules, delivery
         guarantees, log hygiene);
      2. docs/acceptance-mini-app-contour.md §5 (spec #19 — entry, main
         screen, project screen, intake, handover, own media, errors);
      3. docs/acceptance-admin-crm-contour.md §5 (spec #20 — registry,
         corrections, delete/restore, journals, reference data,
         administrators, photo replacement, system status, role
         checks).
      Expected: every item of all three checklists passes, with the
      outcomes recorded (their §6/§7/§8 result sections). THIS is where
      decisions #3, #5, #7, #12 and slices #17–#20 are accepted — the
      product functionality; this checklist does not duplicate them.
      The checklists' own prerequisites (§1 of each) are covered by T1.
- [ ] **T5. The backup mark becomes visible in the CRM (story 18;
      decisions #14, #20).** Steps: after T4 created real acceptance
      data (receipts with photos), run the backup job ONCE against the
      test contour's data — the environment overrides win over the
      config file (docs/backup.md, «Configuration contract»):
      `BACKUP_DATA_DIR=/opt/account-disks-test/data-test
      BACKUP_APP_ENV_FILE=/opt/account-disks-test/.env
      /opt/account-disks/ops/backup/backup.sh`. Then open the test CRM
      → «Системный статус» (admin-crm checklist §5 J). Expected:
      `data-test/last-backup.txt` carries a fresh UTC ISO 8601 mark;
      the screen shows «backup от DD.MM.YYYY HH:MM» (re-zoned to
      Europe/Moscow) instead of «бэкапов не было» — the story-18 chain
      (backup job → marker file → `GET /api/system-status/backup` → CRM
      screen, server/src/domain/backup-mark.ts) proven end to end on
      the acceptance contour. Note: this snapshot (with the real
      acceptance photos) lands on the firm's file server and counts
      toward the 12; it may be kept (a valid backup of the test
      contour) or removed via `sftp`. OPTIONAL strengthening: re-run
      `restore-check.sh` on the spare server now — the newest snapshot
      is this test one, so the photo-opening check runs NON-vacuously
      on the real acceptance photos (magic bytes per extension).

## 9. The story-21 guarantee: production empty and silent until
acceptance (decision #15)

Story 21: «боевой контур до прохождения приёмки оставался пуст и
молчит, чтобы в учётную группу не уходили тестовые сообщения». The
guarantee holds by construction AND is verified explicitly here — the
verification is part of the acceptance verdict.

- [ ] **S1. The test contour carries ONLY test credentials (decision
      #15; spec #18 story 19).** Steps: the T2 isolation check, restated
      as the verdict input: the test `.env` and the running test
      container's environment hold the SECOND bot token and the TEST
      group id only — never the production token, never the production
      group. Expected: `docker inspect <test app container> --format
      '{{range .Config.Env}}{{println .}}{{end}}' | grep TELEGRAM`
      shows the test values (docs/test-contour.md, «Proving isolation
      locally»). Any message T4 generates goes to the TEST group only
      (the same check as acceptance-mini-app-contour.md §5 G4).
- [ ] **S2. The production database holds no events (decision #15:
      «при первом запуске он пуст»).** Steps: on the VPS (the `sqlite3`
      CLI from §6 B1, or the API with the admin's `initData`):
      `sqlite3 /opt/account-disks/data/disks.db "SELECT COUNT(*) FROM receipts; SELECT COUNT(*) FROM outbox;"`.
      Expected: `0` and `0` — no intake, no handover, no queued
      notification; only the seed rows (media types, first
      administrator) exist. The outbox sender therefore has nothing to
      post: silence by construction, and `/healthz` stays 200 because
      the sender keeps ticking on an empty queue (§5 M1).
- [ ] **S3. The production group receives nothing during acceptance
      (decision #15; story 21).** Steps: (a) check «Учет материалов
      Ника Диджитал» manually at the start and at the end of the
      acceptance window; (b) confirm the production mini app is NOT
      registered for the production bot yet (BotFather `/newapp` for
      the production bot is deferred to go-live, go-live.md §1 —
      without it the `t.me/<bot>/<app>` entry link does not exist);
      (c) recall the production bot is a sender only — long polling is
      never started (spec #18), so it cannot receive or answer
      anything. Expected: no message from the production bot in the
      accounting group at any point of the acceptance; all test
      traffic went through the second bot (S1).
- [ ] **S4. The production stack state during acceptance is known and
      safe (decision #15).** Steps: confirm with `docker compose ps` in
      `/opt/account-disks` at the end of acceptance. Expected: either
      the stack is DOWN (the §1/§8 state — the intended one during the
      test-contour phase; the data bind mount survives untouched), or
      it is UP and silent by construction (S2). In the up-state the
      heartbeat check must be active (pings flowing); in the down-state
      the healthchecks.io check is PAUSED for the planned maintenance
      (docs/heartbeat.md) and is resumed at go-live (go-live.md §5) —
      a paused check cannot page the admin during acceptance.

## 10. Coverage audit

### 10.1 Spec #21 stories → checklist items

| Story | Theme (spec #21) | Items | Decisions |
| ----- | ---------------- | ----- | --------- |
| 1 | push to main auto-deploys | D2 | #13 |
| 2 | every PR runs typecheck, lint, tests | D8 | #13 |
| 3 | main protected: merge only via green PR | D8 | #13 |
| 4 | rollback = deploy the previous tag | D6 | #13 |
| 5 | migrations at deploy, forward only; DB rollback via backup | D3 | #13 |
| 6 | data in the bind mount, outside the image | D4 | #13 |
| 7 | GHCR keeps the 5 newest tags | D5 | #13 |
| 8 | SSH key in GitHub Secrets; `.env` mode 600 | D7 | #13, #16 |
| 9 | first VPS setup manual, one time | D1 | #13 |
| 10 | JSON stdout logs, rotation 10 МБ × 5, `docker compose logs` | L1–L3 | #16 |
| 11 | token and `initData` never in logs | L4 | #16 |
| 12 | heartbeat every 5 min: container, `/healthz`, disk | M2, M3 | #16 |
| 13 | `/healthz` 503 when the bot is silent > 10 min or the DB is down | M1 | #16 |
| 14 | disk above 90% is a failure signal | M4 | #16 |
| 15 | lost ping → email in a separate technical channel | M5, M6 | #16 |
| 16 | weekly full SFTP copy (DB + photos + configs) | B1, B2 | #14 |
| 17 | retention: the 12 most recent snapshots | B3 | #14 |
| 18 | «backup от <дата>» visible in the admin CRM | B2 (marker), T5 (display) | #14, #20 |
| 19 | weekly restore check: record counts, photo opening | R1–R4 | #14 |
| 20 | test contour on the same VPS, isolated | T1–T3 | #15 |
| 21 | production empty and silent until acceptance | S1–S4 (with T4) | #15 |

Result: 21/21 stories covered.

### 10.2 Decisions → where they are accepted

The ticket composes the checklist FROM decisions #3, #5, #7, #12,
#14–#20. Product decisions are accepted INSIDE the product-contour
checklists (run as item T4); infrastructure decisions are the new
items of this checklist:

| Decision | Theme | Where accepted | Split |
| -------- | ----- | -------------- | ----- |
| #3 | rights, administrators, change log | product-contour checklists: admin-crm §5 A4, D–F, H, K; telegram §5A (admin seed) — run in T4 | contour |
| #5 | notifications and the in-stock view | telegram §5B (the three events); mini-app §5 B1–B7 — T4 | contour |
| #7 | duplicates and input behavior | telegram §5C (normalization, photo rules); mini-app §5 D7, E4; admin-crm §5 G1 — T4 | contour |
| #12 | data schema (docs/data-model.md) | migrations + seeds at startup: D3 (infra); data rules: telegram §5C — T4 | infra D3 + contour |
| #14 | backup scheme (weekly SFTP, 12 snapshots, restore check, marker) | §6 (B1–B4), §7 (R1–R4), T5 (CRM display) | infra-new |
| #15 | test bar, test contour, acceptance order, silence guarantee | §1 (run order), §8 (T1–T5), §9 (S1–S4); the product bar itself is the three checklists (T4) | infra-new + contour |
| #16 | logging and monitoring (JSON, rotation, redact, heartbeat, thresholds, technical channel) | §4 (L1–L4), §5 (M1–M6) | infra-new |
| #17 | backend core (cards, projects, journal, outbox) | product-contour checklists (server API behavior); infra support: D2–D4 (deploy, migrations, data) | contour + infra D2–D4 |
| #18 | Telegram integration (auth, membership, outbox sender) | acceptance-telegram-contour.md §5 — T4; infra: L4 (redaction), M1 (sender liveness in `/healthz`) | contour + infra L4, M1 |
| #19 | mini app participants | acceptance-mini-app-contour.md §5 — T4; infra: SPA served through Caddy (D2, go-live §4) | contour + infra |
| #20 | admin web CRM | acceptance-admin-crm-contour.md §5 — T4; infra: the backup mark source — B2/T5 | contour + infra B2/T5 |

Result: every decision #3, #5, #7, #12, #14–#20 is accounted for. The
split is explicit: #14, #15, #16 are accepted by NEW infrastructure
items of this checklist; #3, #5, #7, #12 (and the slices #17–#20) are
accepted by the three product-contour checklists inside item T4, with
the infrastructure contributions listed alongside.

## 11. Result, manual remainder, defect handling

The user performs the checklist personally and records the outcome of
each item. The production contour stays empty and silent until
acceptance passes (decision #15); go-live means acceptance done and
follows [go-live.md](go-live.md) — never before.

What remains manual (cannot be done by an agent, stated plainly — the
precedent is ticket #47, which stayed open for exactly this):

- Everything that needs the real infrastructure: the VPS itself (§3–§7),
  the firm's file server (B1–B3), the spare server (R1–R4), the
  healthchecks.io account (M3, M5, R2), the BotFather steps (D1's bot,
  T1's second bot), and the DNS records (D1, T1).
- Ticket #67 acceptance criteria 3–4 («приёмка пройдена пользователем
  на тестовом контуре», «боевой контур молчит до приёмки») are USER
  actions on infrastructure that does not exist yet: they close when
  the user runs this checklist on the real test contour and records the
  outcomes (§9 is the verdict input for criterion 4). The agent-side
  criteria — the checklist composed from the decisions (criterion 1),
  covering deploy, logs, monitoring, backups, restore verification, and
  the test contour (criterion 2), and the go-live procedure (criterion
  5: deploy from the latest image, migrations applied) — are delivered
  by this document and by docs/go-live.md.

Any failed check becomes an issue in this repository
(vladpap/account-disks) with the observed behavior and the expected
one: fix it in a follow-up slice or register it as an issue — an
unregistered failed check blocks the acceptance verdict. After fixes,
re-run the affected items and the items that depend on them (§1 shows
the phase order; §10.1 shows the story dependencies — e.g. a D2 defect
invalidates D3–D8 and every phase built on the deploy).