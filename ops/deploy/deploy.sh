#!/usr/bin/env bash
#
# Deploy the account-disks application stack on the VPS (ticket #61).
#
# Sequence, in order:
#   1. pull the requested image tag of the app service,
#   2. recreate the app container with IMAGE_TAG set (docker compose
#      up -d --no-build --pull never),
#   3. wait until the container answers /healthz with HTTP 200,
#   4. record the deployed tag in a marker file.
#
# Migrations: the server applies pending drizzle migrations itself at
# startup, before it begins serving (Dockerfile CMD, ADR 0001), so this
# script needs no separate migration step. Migrations run forward only
# (decision #13); rolling the database back means restoring a backup
# (ticket #63), not re-running an old image against a newer schema.
#
# Usage (on the VPS, as the deploy user):
#   IMAGE_TAG=sha-1a2b3c4 bash deploy.sh
#   or:  bash deploy.sh sha-1a2b3c4
#
# The CI deploy job (ticket #61, .github/workflows/ci.yml) copies this
# script from the repository to the VPS home directory and runs it the
# same way, so manual debugging uses exactly the pipeline's sequence.
#
# Environment variables (the tag is required, the rest have defaults):
#   IMAGE_TAG                     tag to deploy; the first argument wins
#   DEPLOY_DIRECTORY              deployment directory,
#                                 default /opt/account-disks
#   DEPLOYED_TAG_FILE             marker file written after a successful
#                                 deploy, default
#                                 <DEPLOY_DIRECTORY>/DEPLOYED_IMAGE_TAG
#   HEALTH_CHECK_MAX_ATTEMPTS     /healthz poll attempts, default 12
#   HEALTH_CHECK_INTERVAL_SECONDS pause between attempts, default 5
#   HEALTH_PROBE_TIMEOUT_SECONDS  timeout of one probe request, default 5
#
# Exit codes: 0 when the new version answers /healthz with 200;
# non-zero on any failure — the last 50 app log lines go to stderr.

set -euo pipefail

# --- Configuration ---------------------------------------------------------

DEPLOY_DIRECTORY="${DEPLOY_DIRECTORY:-/opt/account-disks}"
DEPLOYED_TAG_FILE="${DEPLOYED_TAG_FILE:-${DEPLOY_DIRECTORY}/DEPLOYED_IMAGE_TAG}"
HEALTH_CHECK_MAX_ATTEMPTS="${HEALTH_CHECK_MAX_ATTEMPTS:-12}"
HEALTH_CHECK_INTERVAL_SECONDS="${HEALTH_CHECK_INTERVAL_SECONDS:-5}"
HEALTH_PROBE_TIMEOUT_SECONDS="${HEALTH_PROBE_TIMEOUT_SECONDS:-5}"
APP_SERVICE_NAME="app"
HEALTHZ_PATH="/healthz"
APP_INTERNAL_PORT="3000"
APP_LOG_TAIL_LINES="50"
# Canonical image-tag length limit (Docker tag limit; GHCR enforces the
# same). The deploy job in .github/workflows/ci.yml mirrors this rule —
# keep the two in sync (docs/deployment.md, «Image tag rule»).
MAX_IMAGE_TAG_LENGTH=128

# Prints one log line to stdout.
# Arguments: the message.
log() {
  printf 'deploy: %s\n' "$*"
}

# Aborts the run with an error line on stderr and exit code 1.
# Arguments: the message describing what failed.
fail() {
  printf 'deploy: ERROR: %s\n' "$*" >&2
  exit 1
}

# --- Pre-flight ------------------------------------------------------------

command -v docker >/dev/null 2>&1 || fail "docker is not installed"
docker compose version >/dev/null 2>&1 || fail "docker compose is not available"

# Canonical image-tag rule (the single definition; mirrored by the deploy
# job in .github/workflows/ci.yml and documented in docs/deployment.md):
# the tag must start with an alphanumeric character, contain only the
# Docker-tag-safe charset [a-z0-9._-] (lowercase, as GHCR requires), and
# be at most MAX_IMAGE_TAG_LENGTH (128) characters long. The tags the
# pipeline itself produces — sha-<7 lowercase hex> and "latest" — pass.
IMAGE_TAG="${1:-${IMAGE_TAG:-}}"
if [ -z "$IMAGE_TAG" ]; then
  fail "no image tag given: pass it as the first argument or set IMAGE_TAG"
fi
if [[ ! "$IMAGE_TAG" =~ ^[a-z0-9][a-z0-9._-]*$ ]]; then
  fail "invalid image tag '$IMAGE_TAG' (canonical rule: must start with a letter or digit, then only a-z 0-9 . _ -)"
fi
if [ "${#IMAGE_TAG}" -gt "$MAX_IMAGE_TAG_LENGTH" ]; then
  fail "invalid image tag '$IMAGE_TAG' (longer than $MAX_IMAGE_TAG_LENGTH characters)"
fi

[ -d "$DEPLOY_DIRECTORY" ] || fail "deployment directory not found: $DEPLOY_DIRECTORY"
cd "$DEPLOY_DIRECTORY"
[ -f docker-compose.yml ] || fail "docker-compose.yml not found in $DEPLOY_DIRECTORY"

log "deploying image tag '$IMAGE_TAG' from $DEPLOY_DIRECTORY"

# --- Pull and recreate ------------------------------------------------------

# IMAGE_TAG passes through the environment: docker compose reads it for
# the ${IMAGE_TAG} interpolation in docker-compose.yml, and shell
# environment wins over the .env file. The .env itself is never
# modified here or by the pipeline (docs/deployment.md).
log "pulling the image"
IMAGE_TAG="$IMAGE_TAG" docker compose pull "$APP_SERVICE_NAME"

log "recreating the app container"
# --no-build --pull never: the image must come from the pull above. The
# VPS never builds (decision #13: images are built in CI only), so a
# missing image has to fail loudly instead of compiling on the server.
IMAGE_TAG="$IMAGE_TAG" docker compose up -d --no-build --pull never "$APP_SERVICE_NAME"

# --- Health check -----------------------------------------------------------

# The probe runs node inside the app container (the runtime image ships
# Node 22 with a built-in fetch), so it needs no published port, no
# domain, and no TLS certificate — it works on the very first deploy,
# before Caddy has issued anything.
container_id="$(docker compose ps -q "$APP_SERVICE_NAME")"
[ -n "$container_id" ] || fail "the app container was not created"

HEALTH_PROBE_TIMEOUT_MS=$((HEALTH_PROBE_TIMEOUT_SECONDS * 1000))
probe_script="fetch('http://127.0.0.1:${APP_INTERNAL_PORT}${HEALTHZ_PATH}', { signal: AbortSignal.timeout(${HEALTH_PROBE_TIMEOUT_MS}) })
  .then((response) => process.exit(response.ok ? 0 : 1))
  .catch(() => process.exit(1))"

probe_healthz() {
  docker compose exec -T "$APP_SERVICE_NAME" node -e "$probe_script" >/dev/null 2>&1
}

show_app_logs_on_failure() {
  docker compose logs --tail "$APP_LOG_TAIL_LINES" "$APP_SERVICE_NAME" >&2 || true
}

log "waiting for ${HEALTHZ_PATH} to return 200 (max ${HEALTH_CHECK_MAX_ATTEMPTS} attempts, ${HEALTH_CHECK_INTERVAL_SECONDS}s apart)"
health_check_passed=0
attempt_number=1
while [ "$attempt_number" -le "$HEALTH_CHECK_MAX_ATTEMPTS" ]; do
  # Fail fast when the container is not running (crash at startup, e.g.
  # a bad migration or a missing environment variable): waiting the
  # whole budget for a dead container only hides the log lines that
  # explain the crash.
  container_state="$(docker inspect -f '{{.State.Status}}' "$container_id" 2>/dev/null || true)"
  if [ "$container_state" != "running" ]; then
    printf 'deploy: ERROR: app container state is "%s" (expected "running")\n' "$container_state" >&2
    show_app_logs_on_failure
    exit 1
  fi
  if probe_healthz; then
    health_check_passed=1
    break
  fi
  log "attempt ${attempt_number}/${HEALTH_CHECK_MAX_ATTEMPTS}: ${HEALTHZ_PATH} not 200 yet"
  sleep "$HEALTH_CHECK_INTERVAL_SECONDS"
  attempt_number=$((attempt_number + 1))
done

if [ "$health_check_passed" -ne 1 ]; then
  printf 'deploy: ERROR: %s did not return 200 within %d attempts\n' \
    "$HEALTHZ_PATH" "$HEALTH_CHECK_MAX_ATTEMPTS" >&2
  show_app_logs_on_failure
  exit 1
fi

# --- Record the deployed tag -------------------------------------------------

# The marker records the last deploy that passed the health check, so
# operators can see what should be running without docker inspect. It
# is written only on success and is informational — docker itself
# remains the source of truth for the running image.
printf '%s\n' "$IMAGE_TAG" > "$DEPLOYED_TAG_FILE"
log "deployed '$IMAGE_TAG': ${HEALTHZ_PATH} answers 200, marker written to $DEPLOYED_TAG_FILE"