# Deployment (ticket #58)

Production layout per ADR 0001: one app container (API + SPA + Telegram
outbox sender in a single process) behind Caddy with automatic HTTPS,
all state outside the image. The VPS itself is provisioned manually
once (decision #13); this document describes the deployment directory,
the one-time setup, and the daily commands. The local demo (no VPS, no
domain) is at the bottom.

## Deployment directory on the VPS

Everything lives in `/opt/account-disks`:

```
/opt/account-disks/
├── docker-compose.yml   # production stack (from the repository)
├── Caddyfile            # reverse proxy + automatic HTTPS (from the repository)
├── .env                 # secrets and domain, mode 600 — created on the
│                        # host from .env.example, never committed
└── data/                # bind mount, must be owned by uid 1000
    ├── disks.db         # SQLite database (+ -wal/-shm companions)
    ├── photos/          # uploaded photos: photos/<year-month>/<file>
    └── last-backup.txt  # backup marker written by the backup job (#63)
```

The `./data` mount in docker-compose.yml is relative to the compose
file, so on the VPS it resolves to `/opt/account-disks/data`. The
container runs as the unprivileged `node` user (uid 1000) and must be
able to write there. The Dockerfile itself contains no data and no
secrets; `DATABASE_PATH`, `PHOTO_STORAGE_DIR`, and `SPA_DIR` are pinned
explicitly in the compose file, never left to working-directory
defaults.

## One-time setup (per decision #13)

On the VPS, as the deploy user:

```sh
# 1. Deployment directory and data bind mount (uid 1000 = container user).
sudo mkdir -p /opt/account-disks/data
sudo chown -R 1000:1000 /opt/account-disks/data

# 2. Get docker-compose.yml, Caddyfile, and .env.example there
#    (git clone or scp from the repository), then:
cd /opt/account-disks
cp .env.example .env
chmod 600 .env
# 3. Edit .env: TELEGRAM_BOT_TOKEN, TELEGRAM_GROUP_CHAT_ID, APP_DOMAIN
#    (and ADMIN_TELEGRAM_ID before the very first start — the first-admin
#    seed is one-shot).

# 4. Point the DNS record for APP_DOMAIN at this VPS (Let's Encrypt
#    needs it before the first start), then:
docker compose up -d
```

## Daily operations

```sh
docker compose ps                     # container states
docker compose logs -f app            # follow application logs
docker compose logs --tail 100 caddy  # recent Caddy logs
docker compose pull && docker compose up -d   # update to a new image
docker compose down                   # stop; ./data survives untouched
```

Logs: the app writes JSON lines to stdout via pino (secrets redacted by
the application, decision #16); Docker rotates them with the json-file
driver at max-size 10 MB × max-file 5 on both services, so the disk
stays bounded. Read them only through `docker compose logs` — the raw
rotated files under /var/lib/docker are an implementation detail.

Data: the SQLite file, the photo tree, and `last-backup.txt` live in
the `./data` bind mount, so they survive `docker compose down`, image
rebuilds, and container recreation. Only the Caddy certificate state
lives in the named volumes `caddy_data`/`caddy_config` (removing them
with `docker compose down -v` only forces certificate re-issuance).

## Local demo (ticket #58 acceptance, no VPS and no domain)

The demo override (`docker-compose.demo.yml` + `Caddyfile.demo`) builds
the image locally, gives the app placeholder Telegram credentials, and
serves Caddy on localhost with its internal CA on ports 8080/8443.
Data uses the same `./data` bind mount as production (gitignored).

```sh
# From a repository checkout, with placeholder values (never real
# secrets) in .env — APP_DOMAIN must exist for compose interpolation:
printf 'TELEGRAM_BOT_TOKEN=0000000000:DEMO_PLACEHOLDER_NOT_A_REAL_TOKEN\nTELEGRAM_GROUP_CHAT_ID=-1000000000000\nAPP_DOMAIN=localhost\n' > .env

# Build and start the stack:
docker compose -f docker-compose.yml -f docker-compose.demo.yml up --build -d

# Verify: /health through Caddy over plain HTTP and TLS:
curl -i http://localhost:8080/health        # 200 {"status":"ok"}
curl -ki https://localhost:8443/health      # 200 (internal CA: -k)
curl -si http://localhost:8080/ | head -1   # 200 — the SPA is served

# Log rotation settings in effect (expect max-size 10m, max-file 5):
docker inspect $(docker compose -f docker-compose.yml -f docker-compose.demo.yml ps -q app) \
  --format '{{json .HostConfig.LogConfig}}'

# Data persistence: ./data/disks.db and ./data/last-backup.txt survive
# a full image rebuild:
docker compose -f docker-compose.yml -f docker-compose.demo.yml build --no-cache app
docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d

# Teardown (bind-mounted ./data is NOT removed by compose):
docker compose -f docker-compose.yml -f docker-compose.demo.yml down
```

The demo bot credentials are deliberately fake. The bot is a sender
only — long polling is never started (decision #5 of issue #18) — so a
fake token causes no Telegram traffic at startup; the process must and
does keep serving `/health`.

## Notes for the following tickets

- CD (#61): publishes `ghcr.io/vladpap/account-disks/app:<tag>` and
  sets `IMAGE_TAG` in the deployment `.env` (or via
  `IMAGE_TAG=... docker compose up -d`) to deploy/rollback by tag. The
  server applies drizzle migrations itself at startup — no separate
  migration step is needed before `up -d`.
- VPS setup (#62): manual first-time setup is the section above.
- Backups (#63): copy the whole `./data` directory (SQLite file, photos
  tree) plus the deployment `.env`, and write the backup timestamp to
  `./data/last-backup.txt` (convention pinned by
  server/src/domain/backup-mark.ts).
- Test contour (#66): a separate deployment directory on the same VPS
  (its own docker-compose.yml or overrides, its own `.env` with a
  second bot, its own `data/`, a test subdomain through Caddy). Use a
  different compose project name (`-p account-disks-test`) so it never
  collides with the production stack.