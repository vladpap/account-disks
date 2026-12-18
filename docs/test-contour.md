# Test contour (ticket #66, decision #15)

The test contour is a second, isolated deployment of the same
application on the same VPS, where the manual acceptance of the product
runs without touching the production contour: its own container, its
own `.env` (the SECOND bot from @BotFather), its own SQLite file and
photo directory, its own test subdomain through Caddy, and its own test
group for notifications. The production contour stays empty and silent
until acceptance passes; go-live happens only after (decision #15).

The production stack itself — layout, env contract, daily commands — is
documented in [deployment.md](deployment.md); the one-time VPS setup
comes first ([vps-first-setup.md](vps-first-setup.md)). This document
covers only what is different about the test contour.

## Layout on the VPS

The test contour has its own deployment directory, fully separate from
`/opt/account-disks`:

```
/opt/account-disks-test/
├── docker-compose.test.yml   # test stack (copied from the repository)
├── Caddyfile.test            # test subdomain + automatic HTTPS
├── .env                      # SECOND bot, test group, test domain,
│                             # mode 600 — written by the wizard, never
│                             # committed
└── data-test/                # bind mount, must be owned by uid 1000
    ├── disks.db              # SQLite database (+ -wal/-shm companions)
    └── photos/               # uploaded photos
```

The stack is its own compose project named `account-disks-test`, run
from that directory:

```sh
docker compose -f docker-compose.test.yml -p account-disks-test up -d
```

Everything compose resolves relatively — the `./data-test` mount, the
`env_file: .env`, the Caddyfile mount — is relative to this directory,
so no test-contour command can reach a production path.

## Env contract

The test `.env` contract lives in
[ops/test-contour/test.env.example](../ops/test-contour/test.env.example).
The values that matter and differ from production:

| Variable               | Meaning                                                        |
| ---------------------- | -------------------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN`   | The SECOND bot (decision #15: never the production token).      |
| `TELEGRAM_GROUP_CHAT_ID` | The TEST group (a negative integer id); the bot is its admin. |
| `TEST_APP_DOMAIN`      | The test subdomain Caddy serves; compose fails fast without it. |
| `ADMIN_TELEGRAM_ID`    | Your Telegram id — the one-shot first administrator of the test database; set before the very first start. |

`IMAGE_TAG` pins the image version (default `latest`, the same GHCR
image production runs). `TEST_CADDY_HTTP_PORT`/`TEST_CADDY_HTTPS_PORT`
override Caddy's published ports (default 80/443) — for workstation
demos only; see below.

## Manual steps: the wizard

Everything only a human can do — before acceptance — is walked through
by an interactive wizard:

```sh
# On the VPS, as the deploy user, from a repository checkout:
bash ops/test-contour/setup-test-contour.sh
bash ops/test-contour/setup-test-contour.sh --dry-run   # print the plan only
bash ops/test-contour/setup-test-contour.sh --help      # usage
```

The stages: prepare `/opt/account-disks-test` (directories, uid 1000 on
the data directory); create the SECOND bot in @BotFather and capture
its token; create the test group; add the bot to the group and make it
an administrator; find the group chat id (the wizard queries the
Telegram API itself, with a manual fallback); capture your Telegram
user id as the first administrator; choose the test subdomain and point
its DNS record at the VPS; register the mini app for the test bot
(BotFather `/newapp`, URL = the test subdomain) and pin its
`t.me/<bot>/<app>` link in the test group — the participant entry point
required by the acceptance checklists; copy the compose files and write
the `.env` at mode 600. Re-runs keep the saved values, so it is safe to
stop and resume. Like the production setup wizard
([vps-first-setup.md](vps-first-setup.md)), it never starts the stack —
the first `docker compose up -d` is a deliberate human decision.

## One-time setup and daily commands

After the wizard (or by hand, mirroring
[docs/deployment.md](deployment.md#one-time-setup-per-decision-13)):

```sh
cd /opt/account-disks-test
# .env must exist at mode 600 (the wizard wrote it) with the values
# above; the DNS record for TEST_APP_DOMAIN must point at this VPS.
docker compose -f docker-compose.test.yml -p account-disks-test up -d
```

Daily operations mirror production, always with the test project flag:

```sh
docker compose -f docker-compose.test.yml -p account-disks-test ps
docker compose -f docker-compose.test.yml -p account-disks-test logs -f app
docker compose -f docker-compose.test.yml -p account-disks-test pull \
  && docker compose -f docker-compose.test.yml -p account-disks-test up -d
docker compose -f docker-compose.test.yml -p account-disks-test down   # data-test/ survives
```

Log rotation is the same as production: json-file, max-size 10 MB,
max-file 5 on both services (decision #16).

## Isolation: why the test contour cannot touch production

Isolation is by construction, not by convention:

- **Separate compose project** (`-p account-disks-test`): containers,
  networks, and named volumes are namespaced by project; production
  commands never list test containers and vice versa.
- **Separate compose file**: `docker-compose.test.yml` is
  self-contained — it never includes or merges with the production
  `docker-compose.yml`, so it cannot inherit a production service,
  mount, or port.
- **Separate `.env`**: the app reads the test directory's `.env`
  (`env_file`), which holds the second bot and the test group; the
  production `.env` is never referenced. Compose interpolation reads
  the same test `.env` — a missing `TEST_APP_DOMAIN` aborts the whole
  command at parse time, before any service starts.
- **Separate data**: `./data-test` resolves inside the test directory;
  production data lives in `/opt/account-disks/data` and no test
  command mounts it.
- **Separate Caddy state**: its own Caddy instance and its own
  certificate store (`caddy_test_data`/`caddy_test_config` volumes).
- **Separate domain**: the test subdomain has its own DNS record and
  its own certificate; test traffic never touches the production site.

Ports are the one shared resource, and the intended flow keeps it
clear: Let's Encrypt issuance needs 80/443, so the test Caddy binds
them by default — and the production contour is empty and silent until
acceptance passes (decision #15), so its Caddy is not competing for
those ports during acceptance. If you ever run both Caddys at once,
stop the production stack first (`docker compose down` in
`/opt/account-disks`; data survives).

## Local demo (workstation, no VPS and no domain)

The same pattern as the production demo
([deployment.md](deployment.md#local-demo-ticket-58-acceptance-no-vps-and-no-domain)):
the test stack runs in a scratch directory OUTSIDE the repository, with
placeholder credentials and Caddy's internal CA on ports 9080/9443
(distinct from the production demo's 8080/8443 and from 80/443).

```sh
# From a repository checkout. Build the app image once (cached after
# the first build). If the production demo image is already present,
# retagging it is equivalent — both are the same Dockerfile at the
# same commit:
docker build -t account-disks-app:test .
# or: docker tag account-disks-app:demo account-disks-app:test

# Scratch project directory — plays the role of /opt/account-disks-test:
# it holds the .env, the Caddyfile copy, and the data-test/ directory,
# because compose resolves every relative path against it.
mkdir -p /tmp/account-disks-test-demo
cp Caddyfile.test /tmp/account-disks-test-demo/
printf 'TELEGRAM_BOT_TOKEN=0000000000:TEST_PLACEHOLDER_NOT_A_REAL_TOKEN\nTELEGRAM_GROUP_CHAT_ID=-1000000000001\nTEST_APP_DOMAIN=localhost\nADMIN_TELEGRAM_ID=1\nTEST_CADDY_HTTP_PORT=9080\nTEST_CADDY_HTTPS_PORT=9443\n' \
  > /tmp/account-disks-test-demo/.env

# Start (note --project-directory: ./data-test and env_file .env
# resolve against the scratch directory, never the repository):
docker compose -p account-disks-test \
  --project-directory /tmp/account-disks-test-demo \
  -f "$PWD/docker-compose.test.yml" \
  -f "$PWD/ops/test-contour/docker-compose.test.local.yml" \
  --env-file /tmp/account-disks-test-demo/.env \
  up -d

# Verify through the test contour's own Caddy (HTTPS is the primary
# check; plain HTTP on 9080 answers 308 to HTTPS, exactly like the
# production Caddyfile does — the internal CA covers localhost):
curl -ki https://localhost:9443/health        # 200 {"status":"ok"}
curl -ki https://localhost:9443/healthz       # 200 {"status":"ok",...}
curl -ki https://localhost:9443/ | head -1    # 200 — the SPA is served

# Teardown (--volumes also removes the test Caddy certificate store;
# the scratch data-test/ directory is removed with it):
docker compose -p account-disks-test \
  --project-directory /tmp/account-disks-test-demo \
  -f "$PWD/docker-compose.test.yml" \
  -f "$PWD/ops/test-contour/docker-compose.test.local.yml" \
  --env-file /tmp/account-disks-test-demo/.env \
  down --volumes
rm -rf /tmp/account-disks-test-demo
```

The placeholder credentials are deliberately fake. The bot is a sender
only — long polling is never started (decision #5 of issue #18) — so a
fake token produces no Telegram traffic; `/health` keeps working.

### Proving isolation locally

While both the production demo and the test demo are up (or even just
the test demo), the separation is observable:

```sh
# Two independent compose projects:
docker compose -p account-disks-test ps        # only test containers
docker compose -p account-disks-demo ps 2>/dev/null || \
  docker ps --filter "name=account-disks" --format '{{.Names}}'

# Data directories are different hosts on disk:
ls /tmp/account-disks-test-demo/data-test      # test: marker files here
ls ./data                                      # production demo: never here

# The app container reads the scratch .env, not the repository one:
docker inspect $(docker compose -p account-disks-test \
  --project-directory /tmp/account-disks-test-demo \
  -f "$PWD/docker-compose.test.yml" \
  -f "$PWD/ops/test-contour/docker-compose.test.local.yml" \
  ps -q app) --format '{{range .Config.Env}}{{println .}}{{end}}' \
  | grep TELEGRAM_BOT_TOKEN
```

## Acceptance

The test contour is where the product acceptance runs
(decision #15). The per-spec checklists, composed by the implementing
agents, are run by the owner personally on this contour:

- [acceptance-telegram-contour.md](acceptance-telegram-contour.md) —
  spec #18 (Telegram integration);
- [acceptance-mini-app-contour.md](acceptance-mini-app-contour.md) —
  spec #19 (participant mini app);
- [acceptance-admin-crm-contour.md](acceptance-admin-crm-contour.md) —
  spec #20 (admin web CRM).

The system-level acceptance checklist (the whole product end to end)
is [acceptance-infrastructure-contour.md](acceptance-infrastructure-contour.md)
(ticket #67), and the transition-to-production runbook is
[go-live.md](go-live.md). Go-live criterion (decision #15):
acceptance passed → the production instance is deployed empty.