# Deployment (tickets #58, #61)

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

Caution about the manual update command above: a bare
`docker compose pull && docker compose up -d` resolves IMAGE_TAG from
the `.env` file (default `latest`). After a rollback deploy it would
move the stack back to `latest` — deploy and roll back tags with
`ops/deploy/deploy.sh` instead (Continuous delivery below).

Data: the SQLite file, the photo tree, and `last-backup.txt` live in
the `./data` bind mount, so they survive `docker compose down`, image
rebuilds, and container recreation. Only the Caddy certificate state
lives in the named volumes `caddy_data`/`caddy_config` (removing them
with `docker compose down -v` only forces certificate re-issuance).

## Continuous delivery (ticket #61)

One GitHub Actions workflow (`.github/workflows/ci.yml`, the same file
as the PR checks) drives everything; decision #13 fixed the scheme:
push to main → checks → image → GHCR → SSH deploy, rollback = deploy
an older tag, GHCR keeps the 5 newest tags, deploy SSH key in GitHub
Secrets.

### Pipeline structure

| Trigger | Jobs | Purpose |
|---|---|---|
| pull_request → main | verify | PR gate (ticket #60); `verify` stays the required status check of the ruleset protecting main |
| push → main | verify → build-and-push → deploy | automatic deploy of the new version (story 1) |
| Run workflow, input `image_tag` | deploy | rollback to an existing tag (story 4) |

- Image: `ghcr.io/vladpap/account-disks/app` — the convention pinned by
  ticket #58 (docker-compose.yml reads the same name with `${IMAGE_TAG}`).
- Tags per push: `sha-<first 7 chars of the commit sha>` (immutable,
  the rollback target) plus the moving `latest` (the compose default
  fallback and a human-friendly pointer at the newest build). Both tags
  go on one image build.
- build-and-push: Buildx, GHCR login with the built-in GITHUB_TOKEN,
  `linux/amd64` only (the VPS is x86_64, decision #13), GitHub Actions
  layer cache, provenance attestations off (single platform).
- deploy: plain `ssh`/`scp` with the DEPLOY_SSH_KEY secret — no
  third-party SSH action, so the key handling and the exact remote
  command stay visible in the workflow file. The job copies
  `ops/deploy/deploy.sh` from the commit being deployed to the deploy
  user's home on the VPS and runs
  `IMAGE_TAG=<tag> bash ~/account-disks-deploy.sh`, which does
  `docker compose pull` → `docker compose up -d --no-build --pull never`
  → waits for `/healthz` (12 attempts × 5 s, container-crash detection,
  app logs on failure) → writes the `DEPLOYED_IMAGE_TAG` marker file.
- The same deploy job serves both paths: on push it uses the tag of the
  commit just built; on workflow_dispatch it uses the typed tag.
  Dispatch deliberately skips verify and build: the tag was already
  verified when it was pushed, and a rollback must not wait for a new
  test cycle.
- Concurrency: runs are serialized per ref — two pushes to main never
  interleave deploys (the second waits), superseded PR runs are
  cancelled.
- SSH host keys are trust-on-first-use (`ssh-keyscan` on every run,
  since runners are ephemeral). Tradeoff: no pinned VPS fingerprint;
  acceptable at this scale — if pinning is ever wanted, store the
  fingerprint in a secret and check it instead of keyscan.

### Image tag rule (canonical)

One rule, defined once and mirrored identically in the two places that
validate a tag — `ops/deploy/deploy.sh` (the `MAX_IMAGE_TAG_LENGTH`
constant) and the deploy job of `.github/workflows/ci.yml`:

> An image tag must start with an alphanumeric character (`a-z0-9`),
> then contain only the Docker-tag-safe charset `[a-z0-9._-]`
> (lowercase, as GHCR requires), and be at most 128 characters long.

The tags the pipeline itself produces pass by construction:
`sha-<first 7 hex chars of the commit sha>` (lowercase hex) and
`latest`. The CI-side copy is defense-in-depth for the untrusted
`workflow_dispatch` input; the deploy-side copy protects manual runs
on the VPS. If the rule ever changes, change both copies and this
section together.

### Migrations and the deploy order

The server applies pending drizzle migrations itself at container
startup, before it begins serving (Dockerfile CMD, ADR 0001), so the
deploy sequence `pull` → `up -d` already means "migrations applied
before the new version serves" (story 2). There is no separate
migration step and the VPS never builds or migrates by hand.
Migrations run forward only (decision #13); rolling a database back
means restoring a backup (ticket #63), not re-running an old image
against a newer schema. Image rollback is safe because migrations are
additive-only by decision.

The deviation from decision #13's literal pipeline («pull → drizzle-kit
миграции → up -d») is ratified explicitly: migrations apply
automatically at container startup BEFORE the new version serves
traffic, forward-only; database rollback is via backup restore
(decision #13). A failed migration crashes the container, and the
deploy job detects it (log tail + non-zero exit).

### Rollback (story 4)

Find the tags (the `%2F` is the slash in the package name):

```sh
gh api 'users/vladpap/packages/container/account-disks%2Fapp/versions?per_page=100' \
  --jq '.[] | [.id, .created_at, (.metadata.container.tags | join(","))] | @tsv'
```

Then either:

- GitHub UI: Actions → CI → Run workflow → branch `main` →
  `image_tag` = e.g. `sha-1a2b3c4`; or
- manually on the VPS: `IMAGE_TAG=sha-1a2b3c4 bash ~/account-disks-deploy.sh`
  (from any repository checkout: `bash ops/deploy/deploy.sh sha-1a2b3c4`).

The rollback runs the same deploy job and the same health check; a tag
that does not exist in GHCR fails loudly at `docker compose pull`.
Check afterwards with `docker compose ps` (running image tag),
`cat /opt/account-disks/DEPLOYED_IMAGE_TAG`, and
`curl https://<APP_DOMAIN>/healthz`.

### GHCR retention (story 7)

`ops/deploy/ghcr-retention.sh` runs in the build job right after the
push: it keeps the 5 newest package versions (ordered by `created_at`,
version id as tie-breaker) and deletes every older version through the
GitHub API with the built-in GITHUB_TOKEN (the job's `packages: write`
permission). Deleting a version removes all of its tags; the newest
version always carries `latest`, so `latest` survives every cleanup.
The script is idempotent (nothing to delete once ≤ 5 versions remain;
an already-deleted version is not an error), supports `DRY_RUN=1`, and
can be run by hand with any `packages:write` token.

Consequence: the rollback window is exactly the 5 newest versions. A
tag older than that no longer exists in GHCR and cannot be redeployed
without a fresh build (push to main again).

### CD secrets contract (story 8)

GitHub repository secrets (Settings → Secrets and variables → Actions):

| Secret | Required | Value |
|---|---|---|
| DEPLOY_SSH_KEY | yes | The full private key (PEM, e.g. ed25519) of the deploy user's key pair; the public half lives in the deploy user's `~/.ssh/authorized_keys` on the VPS |
| DEPLOY_HOST | yes | VPS hostname or IP — the address APP_DOMAIN's A record points at |
| DEPLOY_USER | yes | SSH login of the non-root deploy user (decision #13): member of the `docker` group, owner of `/opt/account-disks` from the one-time setup |
| DEPLOY_SSH_PORT | no | SSH port; default 22 |

Notes:

- GITHUB_TOKEN needs no setup: it is built in per run, and the build
  job raises it to `packages: write` through job permissions for the
  GHCR push and the retention deletions.
- The deploy user needs no sudo: the deploy script only runs
  `docker compose` (docker group membership is enough).
- The VPS `.env` (bot token, chat id, APP_DOMAIN) is NOT a GitHub
  secret and NOT managed by the workflow: it is created manually once
  (One-time setup above), stays mode 600, and CI never reads or writes
  it. IMAGE_TAG reaches the stack through the deploy command's
  environment (shell environment overrides `.env` in compose
  interpolation), never by editing the file.

### Verification status (honest, as of this commit)

The workflow has NEVER run on GitHub: the repository has no pushes yet,
so `verify` has never executed on any commit, and the deploy side
additionally needs the VPS and the four secrets (deferred, above). The
first real verification happens with the first PR/push — this
checklist is what that first run must confirm. The ruleset protecting
main already requires the `verify` check, so nothing can merge without
it going green at least once.

### What the first real run must verify manually

Everything below needs the VPS and the secrets; until then it is a
manual checklist. The workflow logic and the deploy script itself have
not been executed on GitHub (see «Verification status» above); the
first push to main is the pipeline's first real run, and this section
is its verification checklist:

1. Create the four secrets above.
2. Push to main: verify goes green, build-and-push publishes
   `sha-<sha>` + `latest` to the GHCR package `vladpap/account-disks/app`,
   retention deletes nothing on the first runs, deploy recreates the
   container and `/healthz` answers 200.
3. After the 6th push, retention deletes the oldest version; `docker
   compose ps` still shows the new tag on the VPS.
4. Rollback: Run workflow with a previous `sha-<sha>` tag → the old
   version runs, `/healthz` 200; a nonsense tag fails at `docker
   compose pull` and the job goes red.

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

- CD (#61): implemented — see Continuous delivery above. The pipeline
  publishes `ghcr.io/vladpap/account-disks/app:<tag>` and deploys by
  tag with `ops/deploy/deploy.sh`; the server applies drizzle
  migrations itself at startup — no separate migration step.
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