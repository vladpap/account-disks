# First-time VPS setup (ticket #62)

This is the prepared order for the one-time manual setup of a production
VPS, from a clean Ubuntu server to a deployment directory that is ready
to start. Per decision #13 (issue #13) the first setup is done manually,
one time, after access is granted — it is not automated into CI/CD. The
interactive wizard `ops/vps-setup/vps-setup-wizard.sh` walks a human
through exactly this order; this document is the reference behind it.

The deployment layout itself (what lives in `/opt/account-disks`, daily
commands) is described in [deployment.md](deployment.md). Read it first.

## Required access and materials

Before starting, a human must have:

- **Root SSH access** to the VPS (a clean Ubuntu 22.04 or 24.04, 2–4 GB
  RAM per spec #21).
- **A domain** they control, with the ability to add an A record for a
  second-level subdomain (e.g. `disks.example.com`).
- **A Telegram bot token** from @BotFather. Creating the bot is a manual
  prerequisite: Telegram → @BotFather → `/newbot` → follow the prompts →
  copy the token. The wizard reminds of this but cannot do it.
- **The group chat id** the bot will post to: add the bot to the group,
  make it an administrator, then use the group's negative numeric id or
  the `@username` of a public group.
- **The admin's personal numeric Telegram id** (used for the one-shot
  first-administrator seed at the very first start).
- **The repository files** `docker-compose.yml`, `Caddyfile`, and
  `.env.example` — from an existing checkout on the VPS, or by cloning
  `https://github.com/vladpap/account-disks.git`.

## Order of steps

The wizard runs the same eight steps; each checks the current state and
skips what is already done, so an interrupted run can simply be repeated.

1. **Server check.** Confirm Ubuntu, root access, enough free disk and
   memory, and working network (needed for the Docker install and later
   for Let's Encrypt).
2. **Deployment user.** Create a dedicated non-root user (default name
   `account-disks`, or confirm an existing one) with `sudo` and the
   `docker` group. Optionally add an SSH public key for later logins.
3. **Docker.** If Docker and the compose plugin are absent, install them
   with the official `get.docker.com` script and enable the service.
4. **Directories.** Create `/opt/account-disks` and
   `/opt/account-disks/data`; the data directory must be owned by
   `1000:1000` because the app container runs as uid 1000
   ([deployment.md](deployment.md)).
5. **Deployment files.** Place `docker-compose.yml`, `Caddyfile`, and
   `.env.example` into `/opt/account-disks` from a repository checkout
   (or clone the repository). An existing `.env` is never overwritten.
6. **Secrets and `.env`.** Collect the four required values interactively
   and write them into `/opt/account-disks/.env` at mode 600 (details in
   the next section).
7. **DNS check.** Verify the A record for the domain points at this VPS
   before any start — Let's Encrypt fails on the first start otherwise.
   The wizard warns and can stop here so the record can be fixed.
8. **First start and verification.** The wizard prints a checklist and
   the exact commands; the human runs them (the wizard never starts the
   stack itself):

   ```sh
   su - account-disks -c 'cd /opt/account-disks && docker compose up -d'

   curl -i https://disks.example.com/health   # 200 {"status":"ok"}
   docker compose ps                          # both containers Up
   docker compose logs -f app                 # JSON application logs
   ```

   If the GHCR image is not published yet (CD, ticket #61), start with
   `docker compose up -d --build` in the same directory instead. If the
   image repository is private, run `docker login ghcr.io` as the
   deployment user first.

## Secrets and the mode-600 `.env`

This step is deliberately separate and is the only place secrets are
handled.

- The file is `/opt/account-disks/.env`, created from `.env.example`,
  **mode 600, owned by the deployment user** — only that user can read
  it. The wizard creates it with `umask 077`, chmods it to 600, and
  re-checks the mode afterwards.
- The wizard **never echoes a secret value back** and never writes
  secrets anywhere else. Hidden input is used for the bot token.
- Required values (`.env.example` is the contract):
  - `TELEGRAM_BOT_TOKEN` — the @BotFather token. A secret: never commit
    it; the application redacts it from logs automatically (decision
    #16).
  - `TELEGRAM_GROUP_CHAT_ID` — negative integer group id or `@username`
    of the notification group.
  - `APP_DOMAIN` — the second-level subdomain Caddy serves with
    automatic HTTPS.
  - `ADMIN_TELEGRAM_ID` — the first administrator, set **before** the
    very first start: the seed is one-shot and creates the admin only
    while the users table is empty.
  - Optional: `ADMIN_FIRST_NAME` (display name of the seeded admin),
    `IMAGE_TAG` (left at `latest` until CD, ticket #61, sets it per
    deploy).
- Values are written unquoted because the wizard validates each one to a
  simple character set; this parses identically in every docker compose
  version (compose reads `.env` twice: for interpolation and via
  `env_file`).
- The file is never committed (`.gitignore` covers `.env`), never copied
  into the image, and is included in the backup set (ticket #63).
- On a re-run of the wizard, existing values are kept unless the human
  explicitly replaces them (Enter keeps the current value).

## Using the wizard

Copy the wizard to the VPS and run it as root:

```sh
scp ops/vps-setup/vps-setup-wizard.sh root@VPS:/root/
ssh root@VPS
bash /root/vps-setup-wizard.sh            # interactive run
bash /root/vps-setup-wizard.sh --dry-run  # print the plan, change nothing
```

Properties: `set -euo pipefail`; idempotent (completed steps are
skipped); Russian console prompts; `--dry-run` prints the plan without
root or a TTY; `--help` prints usage. The wizard stops safely at the DNS
check if the record is missing, and leaves the first start to the human.

## What the wizard does NOT do

- Creating the bot in @BotFather and creating the notification group.
- Creating or editing the DNS record (it only checks and warns).
- The first `docker compose up -d` and any later deploy.
- Backups, heartbeat monitoring, and the test contour (tickets #63–#66).

## Cross-references

- [deployment.md](deployment.md) — deployment directory layout, one-time
  setup summary, daily operations, notes for following tickets.
- `.env.example` — the environment contract (required/optional values).
- `docker-compose.yml` and `Caddyfile` — the production stack and
  reverse proxy.
- Issue #21 (spec: Implementation Decisions) and issue #13 (decision:
  deployment and CD/CI); ADR 0001 (Docker Compose + Caddy, one process).