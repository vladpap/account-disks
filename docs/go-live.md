# Go-live procedure (переход в бой) — spec #21, ticket #67

The transition-to-production runbook. Go-live (переход в бой) happens
ONLY after the system acceptance passes: the user runs the whole system
acceptance checklist on the test contour and records the outcomes —
[acceptance-infrastructure-contour.md](acceptance-infrastructure-contour.md),
including the three product-contour checklists it runs as item T4
(docs/acceptance-telegram-contour.md, acceptance-mini-app-contour.md,
acceptance-admin-crm-contour.md). Until that moment the production
contour is empty and silent: nothing goes to the accounting group
«Учет материалов Ника Диджитал» (decision #15; story 21 — verified by
§9 of the acceptance checklist). After go-live the production contour
serves the accounting group.

Related reading: [deployment.md](deployment.md) (the production stack,
the CD pipeline, rollback), [vps-first-setup.md](vps-first-setup.md)
(the one-time setup whose `.env` already carries the PRODUCTION bot
token), [backup.md](backup.md) (the weekly backups and the emergency
restore), [heartbeat.md](heartbeat.md) (the monitor paused during
acceptance), [test-contour.md](test-contour.md) (where acceptance ran).

## 0. The gate (do not proceed without it)

- [ ] The acceptance checklist is PASSED in full: every item of
      docs/acceptance-infrastructure-contour.md §3–§9 recorded, and all
      three product-contour checklists passed on the test contour
      (item T4).
- [ ] No failed check is unregistered: every failure became an issue
      with the observed and expected behavior (the acceptance checklist
      §11 defect rule) and was either fixed or consciously accepted.
- [ ] The image under test is known: the `sha-<...>` tag the test
      contour ran (the `IMAGE_TAG` in the test `.env`, or `latest` at
      acceptance time).

If main has moved since acceptance, either deploy the exact tag
acceptance verified (§2) or re-run the affected acceptance items
before switching — an unaccepted image must not go live (decision
#15: go-live means acceptance done).

## 1. Prerequisites (one-time, human)

These belong to go-live preparation; some were deferred from the
acceptance phase on purpose so the production contour stayed silent
(acceptance checklist §9 S3):

- [ ] The production bot is an ADMINISTRATOR of the group «Учет
      материалов Ника Диджитал» (`getChatMember` only works for bots
      with admin rights; spec #18 Further Notes; the group id and the
      token were collected at first setup, vps-first-setup.md).
- [ ] Register the mini app for the PRODUCTION bot in @BotFather (the
      `/newapp` flow), with the app URL pointing at the production
      subdomain's HTTPS address (`https://<APP_DOMAIN>`) — the same
      flow the test-contour wizard ran for the test bot
      (docs/test-contour.md). This step was deliberately NOT done
      before acceptance: without it the `t.me/<bot>/<app>` entry link
      does not exist and no test traffic can reach the production
      contour.
- [ ] Pin the message carrying the `t.me/<bot>/<app>` link in «Учет
      материалов Ника Диджитал» — the entry point (decision #4; the
      group's participants enter the mini app from the pinned message).
- [ ] The first administrator exists in the production database: the
      one-shot seed from `ADMIN_TELEGRAM_ID` ran at the very first
      start (docs/vps-first-setup.md; server/src/db/seed.ts). Verify:
      `sqlite3 /opt/account-disks/data/disks.db "SELECT telegram_user_id, is_admin FROM users;"`
      (the `sqlite3` CLI is on the VPS from the backup install,
      docs/backup.md).

## 2. Deploy the production contour from the latest image

The stack was deployed and verified during acceptance (checklist §3)
and stopped afterwards for the test-contour phase (ports 80/443 belong
to the test Caddy; docs/test-contour.md). Bring it back up from the
image under test:

```sh
# On the VPS, as the deploy user — the pipeline's own deploy sequence
# (pull → up -d → wait for /healthz → write the marker file),
# docs/deployment.md «Continuous delivery» / «Rollback»:
IMAGE_TAG=sha-<verified-tag> bash ~/account-disks-deploy.sh
```

or, equivalently from any repository checkout on the VPS:
`IMAGE_TAG=sha-<verified-tag> bash ops/deploy/deploy.sh`. If the
acceptance ran `latest` and main has not moved, `IMAGE_TAG=latest`
resolves to the same image. Do NOT use a bare `docker compose pull &&
docker compose up -d` after a rollback deploy — it would silently move
the stack back to `latest` (docs/deployment.md caution); the deploy
script takes the tag explicitly.

**Migrations apply automatically at container startup** — the server
runs pending drizzle migrations before it begins serving (Dockerfile
CMD; ops/deploy/deploy.sh header; docs/deployment.md «Migrations and
the deploy order»). They run FORWARD ONLY (decision #13): there is no
down-migration step, and a database rollback means restoring a backup
(docs/backup.md «Restore»), never re-running an old image against a
newer schema. Image rollback stays safe because migrations are
additive-only by decision (docs/deployment.md).

Verify after the deploy:

```sh
docker compose ps                                  # both containers Up
cat /opt/account-disks/DEPLOYED_IMAGE_TAG          # the deployed tag
curl -i https://<APP_DOMAIN>/healthz               # 200 {"status":"ok",...}
```

## 3. Data state at go-live

The production database is EMPTY by design (acceptance checklist §9
S2): only the seed rows exist — the four media types («диск»,
«LTO-кассета», «HDCAM-кассета», «DVD») and the first administrator.
No receipt history is migrated from the chat: the system starts from a
clean slate (decision #6 of map #1: перенос записей не делается). The
first real intake is a go-live event, not a migration.

The data itself lives in the `./data` bind mount
(`/opt/account-disks/data`: `disks.db`, `photos/`, `last-backup.txt`)
and survives every deploy and container recreation (docs/deployment.md;
story 6, verified by acceptance item D4).

## 4. DNS and TLS

Already configured at first setup and re-verified by the deploy: the
A record for `APP_DOMAIN` points at this VPS, and Caddy serves the
subdomain with automatic HTTPS (docs/vps-first-setup.md step 7;
docker-compose.yml pins `APP_DOMAIN` fail-fast). Verify the
certificate end to end:

```sh
curl -i https://<APP_DOMAIN>/health        # 200 {"status":"ok"} over a valid certificate
curl -si https://<APP_DOMAIN>/ | head -1   # 200 — the SPA is served
```

If the DNS record or the certificate ever breaks, Caddy fails at
startup and `docker compose logs caddy` names the reason (Let's
Encrypt needs the record BEFORE the first start — vps-first-setup.md).

## 5. First-start verification (the contour is alive and serving)

- [ ] `docker compose ps` — both containers Up, not restarting.
- [ ] `curl -i https://<APP_DOMAIN>/health` → 200 `{"status":"ok"}`.
- [ ] `curl -i https://<APP_DOMAIN>/healthz` → 200 with
      `{"status":"ok","checks":{"database":"ok","sender":"ok"}}`
      (server/src/routes/healthz.ts; the deploy script already waited
      for exactly this).
- [ ] `curl -si https://<APP_DOMAIN>/ | head -1` → 200 — the SPA is
      served through Caddy.
- [ ] Open the mini app via the pinned `t.me/<bot>/<app>` link with
      the admin account: the session check runs, the app loads, and the
      «CRM» button appears (admin-crm checklist §4). The participant
      entry works for any group member.
- [ ] `docker compose logs --tail 20 app` — JSON lines, no secrets
      (the redaction contract, decision #16; acceptance item L4).
- [ ] RESUME the heartbeat monitor: unpause the healthchecks.io check
      (it was paused during the acceptance maintenance window —
      docs/heartbeat.md, docs/acceptance-infrastructure-contour.md §1)
      and confirm a ping arrives within 5 minutes
      (`/var/log/account-disks-heartbeat.log` shows OK lines; the
      dashboard shows the check healthy). The monitor now watches the
      live contour: container, `/healthz`, disk < 90%, every 5 minutes
      (docs/heartbeat.md).

## 6. The accounting group starts receiving ONLY NOW (story 21)

Until this point the production contour was empty and silent (decision
#15, verified by acceptance checklist §9). From now on:

- The bot begins posting to «Учет материалов Ника Диджитал» on real
  events — one message per event: «Поступило · проект „X“», «Отдано ·
  <тип> проект „X“», «Отданы свои носители · <тип> проект „X“»
  (decision #5; spec #18). An empty contour posts nothing at startup:
  the outbox is empty (acceptance item S2).
- The FIRST real intake of media is the go-live moment. Record it
  through the mini app and confirm the notification appears in the
  group — that closes story 21: before acceptance nothing went to the
  group; after go-live the group is served.
- Technical failures (container down, disk full, bot silent) go to the
  admin's TECHNICAL mailbox via healthchecks.io — never to the
  accounting group (decision #16; acceptance items M5–M6).

## 7. Post-go-live monitoring and the first weekly cycles

- [ ] Heartbeat active: pings flowing every 5 minutes (§5 last item);
      the alert email was proven during acceptance (item M5).
- [ ] First weekly backup: the cron runs Sunday 03:00 server time
      (docs/backup.md). The next Monday, confirm in the production CRM
      («Системный статус») that «backup от DD.MM.YYYY HH:MM» shows the
      fresh mark — the story-18 chain live (the display was proven on
      the test contour, acceptance item T5). A missing mark means the
      weekly run failed: `ERROR:` line in
      `/var/log/account-disks-backup.log`; the marker stays at the
      previous good value (docs/backup.md «Failure semantics»).
- [ ] First restore check: the cron runs Sunday 05:00 on the spare
      server (docs/restore-check.md). Confirm the second
      healthchecks.io check received its ping — the latest snapshot
      (now a PRODUCTION one, with real photos) restored for real:
      integrity, record counts vs the manifest, photo baseline,
      selective photo opening. A failure alerts the same technical
      mailbox (no ping → alert after the 2-hour grace).
- [ ] Both cron lines are installed and visible: `crontab -l` on the
      VPS (backup: Sunday 03:00; heartbeat: every 5 minutes) and on the
      spare server (restore check: Sunday 05:00).
- [ ] The rollback window: GHCR keeps the 5 newest image versions
      (docs/deployment.md «GHCR retention») — the tags available for
      rollback are exactly those 5.

## 8. Rollback path (reference)

- Image rollback (minutes): deploy the previous `sha-<...>` tag —
  GitHub UI: Actions → CI → Run workflow → `image_tag`, or on the VPS
  `IMAGE_TAG=sha-<...> bash ~/account-disks-deploy.sh`
  (docs/deployment.md «Rollback», story 4). Migrations are
  additive-only, so the old image runs safely against the newer schema.
- Database rollback: ONLY via a backup restore (decision #13: migrations
  run forward only). The weekly snapshots on the firm's file server are
  the restore source (docs/backup.md); the emergency procedure is the
  «Restore» section there: copy the snapshot's `disks.db`, `photos/`,
  and `env` back into the deployment, then `docker compose up -d`.
  Up to seven days of data can be lost (the weekly cadence — a
  deliberate, agreed risk, decision #14).
- The deploy script's own failure mode: a tag that does not exist in
  GHCR fails loudly at `docker compose pull`; a container that does not
  answer `/healthz` fails the deploy with the last 50 app log lines
  (ops/deploy/deploy.sh) — the contour stays on the previous version.

## What remains manual

Everything in this runbook is a human step on real infrastructure by
design (decisions #13, #15): the deploy tag choice (§2), the BotFather
steps and the pinned message (§1), the go-live moment itself (§6), and
the first-cycle confirmations (§7). The agent-side deliverable of
ticket #67 is the acceptance checklist and this procedure; the
acceptance verdict (ticket #67 criteria 3–4) closes when the user runs
the checklist on the real test contour — the same precedent as ticket
#47.