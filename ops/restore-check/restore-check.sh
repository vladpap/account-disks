#!/usr/bin/env bash
#
# Weekly restore verification of the account-disks backups on the
# spare server (ticket #64, spec #21, story 19, decision #14).
#
# A backup that is only ever WRITTEN is not proven restorable. This
# script closes that gap: once a week, on a free spare server, it
# downloads the LATEST snapshot from the firm's file server and proves
# it can actually be restored:
#
#   1. finds the newest snapshot directory on the remote (the
#      YYYYMMDDTHHMMSSZ naming makes lexicographic order chronological,
#      the same convention as the backup job, ticket #63);
#   2. checks the snapshot is FRESH — the weekly backup must have run
#      (a stale latest snapshot means the backup job failed or never
#      ran; that is a restore-check failure too, and the dead-man ping
#      below is what turns it into an alert);
#   3. validates the marker file last-backup.txt against the convention
#      pinned by server/src/domain/backup-mark.ts (one UTC ISO 8601
#      line);
#   4. downloads the database, copies it to a fresh temporary location,
#      and runs `PRAGMA integrity_check` (must answer ok);
#   5. compares record counts: every table of the restored database
#      against the snapshot's manifest.json baseline (written by the
#      backup job since ticket #64), plus the photo file count and
#      total bytes. Snapshots that predate the manifest have no
#      baseline: the check then runs an honest DEGRADED mode —
#      integrity ok + non-empty core tables — and logs loudly that the
#      full comparison was impossible;
#   6. opens photos selectively: up to PHOTO_SAMPLE_LIMIT files per
#      subdirectory (all of them when a directory is smaller) are
#      checked to exist, to be non-empty, and to carry magic bytes
#      matching their extension (JPEG ffd8ff / PNG 89504e47 — the only
#      two formats the contour stores, server/src/routes/photos.ts);
#   7. ONLY when everything above passes, pings a SECOND dead-man
#      check on the external heartbeat service (same healthchecks.io
#      model as ticket #65, separate check, separate ping URL). A
#      failed or missing weekly job means no ping, and the service
#      emails the SAME technical channel as the production heartbeat.
#
# Failure semantics: any failed step exits non-zero, logs one clear
# reason, and does NOT ping — the silence is the alert. The temporary
# download/restore area is removed on every exit path (EXIT trap), so
# the spare server stays clean and no snapshot copy (including the
# snapshot's `env` secrets... which are deliberately NOT downloaded)
# outlives the run. Overlapping runs are excluded by a flock lock.
#
# Credentials: the same model as the backup job (ticket #63): SFTP
# login + password through `sshpass -e` (SSHPASS environment variable,
# never on the command line, never logged), commands fed to sftp via
# stdin (NOT -b batch mode — that forces BatchMode and skips password
# auth), config file at mode 600. The heartbeat ping URL is a separate
# secret (the key of the alert channel) and lives in the same config.
#
# Requirements on the machine running this script (the spare server):
#   bash, flock, sqlite3 (apt: sqlite3), sshpass (apt: sshpass),
#   sftp/ssh from OpenSSH, curl. See docs/restore-check.md for the
#   crontab line and the manual setup steps.
#
# Exit codes (same convention as ops/heartbeat/heartbeat-check.sh):
#   0  every check passed and the dead-man ping was sent
#   1  a check failed (the reason is in the log) or the ping failed
#   2  configuration error (missing or invalid required value)

set -u
set -o pipefail

# ---------------------------------------------------------------------------
# Named constants (no magic numbers in the logic below)
# ---------------------------------------------------------------------------

# Exit codes of this script (mirrors ops/heartbeat/heartbeat-check.sh).
readonly EXIT_CODE_SUCCESS=0
readonly EXIT_CODE_CHECK_FAILED=1
readonly EXIT_CODE_CONFIG_ERROR=2

# Standard SFTP port when RESTORE_CHECK_SFTP_PORT is not set.
readonly DEFAULT_SFTP_PORT=22

# Snapshot directory naming, identical to the backup job: UTC timestamp
# `YYYYMMDDTHHMMSSZ`, fixed width, so lexicographic order equals
# chronological order and the newest snapshot is the last one sorted.
readonly SNAPSHOT_NAME_PATTERN='^[0-9]{8}T[0-9]{6}Z$'

# Snapshot content file names (the backup job's contract, docs/backup.md).
readonly DATABASE_FILE_NAME='disks.db'
readonly MANIFEST_FILE_NAME='manifest.json'
readonly MARKER_FILE_NAME='last-backup.txt'
readonly PHOTOS_DIR_NAME='photos'

# Marker convention pinned by server/src/domain/backup-mark.ts: a UTC
# ISO 8601 instant (`YYYY-MM-DDTHH:MM:SS`, optional fractional seconds,
# `Z`). The same pattern the CRM's reader applies.
readonly MARKER_TIMESTAMP_PATTERN='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$'

# Core tables of the product (glossary domain: participants, projects,
# media types, receipts). Used ONLY by the degraded mode for snapshots
# that predate the manifest: their counts must be non-zero. The
# outbox is deliberately not core — it is infrastructure that can be
# legitimately empty on a quiet system.
readonly CORE_TABLES_FOR_DEGRADED_CHECK='users projects media_types receipts'

# Photo sampling: at most this many files are opened per subdirectory
# (all of them when a subdirectory holds fewer). The contour stores
# photos as `photos/<year-month>/<uuid>.<jpg|png>`, so each month is
# one subdirectory and the sample spans months.
readonly DEFAULT_PHOTO_SAMPLE_LIMIT=5

# A snapshot older than this many hours means the weekly backup did not
# run or failed: the backup job runs Sunday 03:00 and this check runs
# Sunday 05:00, so the newest snapshot should be hours old. 120 hours
# (5 days) catches a missed weekly run (the next snapshot would be ~168
# hours old) while tolerating a paused maintenance week.
readonly DEFAULT_MAX_SNAPSHOT_AGE_HOURS=120

# Curl timeout for the dead-man ping: a hung request must not hold the
# weekly cron slot open (same value as the heartbeat monitor).
readonly DEFAULT_HTTP_TIMEOUT_SECONDS=10

# Seconds in one hour (snapshot age computation).
readonly SECONDS_PER_HOUR=3600

# Network guards so a dead server can never hang the weekly job (same
# values as the backup job).
readonly SFTP_CONNECT_TIMEOUT_SECONDS=30
readonly SFTP_KEEPALIVE_INTERVAL_SECONDS=15
readonly SFTP_KEEPALIVE_MAX_PROBES=4

# Lock file used to exclude overlapping runs.
readonly DEFAULT_LOCK_FILE='/tmp/account-disks-restore-check.lock'

# Magic bytes of the two photo formats the contour stores (the only
# extensions the photo route accepts, server/src/routes/photos.ts):
# JPEG starts with ff d8 ff, PNG with 89 50 4e 47. Compared as lowercase
# hex read from the file head.
readonly JPEG_MAGIC_HEX_PREFIX='ffd8ff'
readonly PNG_MAGIC_HEX='89504e47'

# Every configuration variable this script understands. The config file
# is sourced only for variables the caller's environment has NOT already
# set, so exported environment always wins over the file (same
# precedence model as the backup job).
CONFIG_VARIABLES=(
  RESTORE_CHECK_SFTP_HOST
  RESTORE_CHECK_SFTP_PORT
  RESTORE_CHECK_SFTP_USER
  RESTORE_CHECK_SFTP_PASSWORD
  RESTORE_CHECK_REMOTE_DIR
  RESTORE_CHECK_PING_URL
  RESTORE_CHECK_KNOWN_HOSTS_FILE
  RESTORE_CHECK_LOCK_FILE
  RESTORE_CHECK_CONFIG_FILE
  RESTORE_CHECK_PHOTO_SAMPLE_LIMIT
  RESTORE_CHECK_MAX_SNAPSHOT_AGE_HOURS
  RESTORE_CHECK_HTTP_TIMEOUT_SECONDS
)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
#
# The log/fail helpers, the SFTP option builder, the run_sftp_session
# wrapper, and the snapshot-name awk parse below are intentionally
# near-identical to ops/backup/backup.sh: both scripts are documented as
# ONE self-contained file copied to their own machine (this one to the
# spare server), so the duplication is an accepted trade-off — see the
# full rationale comment in backup.sh's Helpers section. If the snapshot
# contract changes, update both scripts together (docs/backup.md).

# Prints one timestamped log line to stdout. Cron captures stdout and
# stderr into the restore-check log (docs/restore-check.md).
# Arguments: the message.
log() {
  printf '%s [restore-check] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"
}

# Prints one timestamped error line to stderr (the cron-capturable
# failure signal required by the ticket).
# Arguments: the message.
log_error() {
  printf '%s [restore-check] ERROR: %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*" >&2
}

# Aborts the run with an error log line and exit code 1.
# Arguments: the message describing what failed.
fail() {
  log_error "$*"
  exit "$EXIT_CODE_CHECK_FAILED"
}

# Builds the sshpass+sftp option array with the shared network guards
# and host-key policy (accept-new: trust-on-first-use, same policy as
# the backup job, docs/backup.md). Uses SSHPASS from the environment —
# never the command line.
# Globals read: SSHPASS, RESTORE_CHECK_SFTP_PORT, RESTORE_CHECK_KNOWN_HOSTS_FILE.
# Returns: nothing (populates SFTP_OPTIONS).
build_sftp_options() {
  SFTP_OPTIONS=(
    -P "$RESTORE_CHECK_SFTP_PORT"
    -oConnectTimeout="$SFTP_CONNECT_TIMEOUT_SECONDS"
    -oServerAliveInterval="$SFTP_KEEPALIVE_INTERVAL_SECONDS"
    -oServerAliveCountMax="$SFTP_KEEPALIVE_MAX_PROBES"
    -oStrictHostKeyChecking=accept-new
  )
  if [ -n "${RESTORE_CHECK_KNOWN_HOSTS_FILE:-}" ]; then
    SFTP_OPTIONS+=(-oUserKnownHostsFile="$RESTORE_CHECK_KNOWN_HOSTS_FILE")
  fi
}

# Runs one sftp session against the remote, feeding the commands from a
# file via stdin. Why stdin and NOT sftp's -b batch mode: -b forces ssh
# into BatchMode, which skips password authentication entirely (a
# hard-won finding of ticket #63, verified against a real server).
# Piping commands into stdin keeps the interactive authentication path
# alive, which is exactly what sshpass needs for the login+password
# scheme of decision #14.
# Arguments: $1 = the command file path, $2 = a human-readable session
#   description (used in log lines only).
# Returns: sftp's exit code.
run_sftp_session() {
  local command_file="$1"
  local description="$2"
  sshpass -e sftp "${SFTP_OPTIONS[@]}" "$RESTORE_CHECK_SFTP_USER@$RESTORE_CHECK_SFTP_HOST" \
    < "$command_file"
  local status=$?
  if [ "$status" -ne 0 ]; then
    log_error "sftp session failed ($description): exit $status"
  fi
  return "$status"
}

# Reads one numeric value from the snapshot manifest (one key per line,
# the layout the backup job writes — see docs/backup.md).
# Arguments: $1 = manifest file path, $2 = the JSON key to find.
# Returns: the integer on stdout; empty when the key is absent.
read_manifest_number() {
  local manifest_path="$1"
  local manifest_key="$2"
  sed -n "s/^[[:space:]]*\"$manifest_key\"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p" \
    "$manifest_path" | head -n 1
}

# Reads the snapshotName string from the snapshot manifest.
# Arguments: $1 = manifest file path.
# Returns: the name on stdout; empty when the key is absent.
read_manifest_snapshot_name() {
  local manifest_path="$1"
  sed -n 's/^[[:space:]]*"snapshotName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    "$manifest_path" | head -n 1
}

# Converts a snapshot directory name (YYYYMMDDTHHMMSSZ) to a UTC epoch
# seconds value. GNU date is tried first (the spare server is Ubuntu),
# BSD date second (workstation demos on macOS).
# Arguments: $1 = the snapshot name.
# Returns: the epoch seconds on stdout; empty when no date parser
#   accepts the name (the caller then fails the run — a snapshot whose
#   timestamp cannot be read cannot be age-checked).
snapshot_name_to_epoch_seconds() {
  local snapshot_name="$1"
  local iso_instant="${snapshot_name:0:4}-${snapshot_name:4:2}-${snapshot_name:6:2}T${snapshot_name:9:2}:${snapshot_name:11:2}:${snapshot_name:13:2}Z"
  if epoch_seconds="$(date -u -d "$iso_instant" '+%s' 2>/dev/null)"; then
    printf '%s' "$epoch_seconds"
    return 0
  fi
  if epoch_seconds="$(date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$iso_instant" '+%s' 2>/dev/null)"; then
    printf '%s' "$epoch_seconds"
    return 0
  fi
  return 1
}

# Validates the calendar sanity of a marker timestamp beyond the regex:
# backup-mark.ts rejects calendar-invalid instants (2026-02-30), so
# this check mirrors it. Fractional seconds are stripped for the BSD
# date parser, which does not accept them.
# Arguments: $1 = the trimmed marker content.
# Returns: 0 when a date parser accepts the instant, 1 otherwise
#   (including "no parser available" — the run fails honestly).
marker_instant_is_calendar_valid() {
  local marker_content="$1"
  local marker_without_fraction="$marker_content"
  if [[ "$marker_content" == *.* ]]; then
    marker_without_fraction="${marker_content%%.*}"
  fi
  if date -u -d "$marker_content" '+%s' >/dev/null 2>&1; then
    return 0
  fi
  if date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$marker_without_fraction" '+%s' >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

# Verifies that one sampled photo file can honestly be called "opened":
# it exists, is not empty, and its magic bytes match its extension.
# The contour stores only JPEG and PNG (server/src/routes/photos.ts),
# so any other extension is itself a finding.
# Arguments: $1 = the file path.
# Returns: 0 when the file passes every condition, 1 otherwise (the
#   reason is logged).
verify_photo_file_opens() {
  local file_path="$1"
  local file_name file_extension file_size magic_bytes

  file_name="${file_path##*/}"
  file_extension="$(printf '%s' "${file_name##*.}" | tr '[:upper:]' '[:lower:]')"

  if [ ! -f "$file_path" ]; then
    log_error "photo check: file does not exist: $file_path"
    return 1
  fi

  file_size="$(wc -c < "$file_path" | tr -d '[:space:]')"
  case "$file_size" in
    ''|*[!0-9]*)
      log_error "photo check: cannot read the size of $file_path"
      return 1
      ;;
  esac
  if [ "$file_size" -eq 0 ]; then
    log_error "photo check: file is empty (0 bytes): $file_path"
    return 1
  fi

  # First four bytes as lowercase hex; JPEG needs three, PNG four.
  magic_bytes="$(od -An -tx1 -N4 "$file_path" | tr -d ' \n')"
  case "$file_extension" in
    jpg|jpeg)
      if [ "${magic_bytes:0:${#JPEG_MAGIC_HEX_PREFIX}}" != "$JPEG_MAGIC_HEX_PREFIX" ]; then
        log_error "photo check: $file_path claims .${file_extension} but its magic bytes are ${magic_bytes:0:6} (expected ${JPEG_MAGIC_HEX_PREFIX}...)"
        return 1
      fi
      ;;
    png)
      if [ "${magic_bytes:0:${#PNG_MAGIC_HEX}}" != "$PNG_MAGIC_HEX" ]; then
        log_error "photo check: $file_path claims .png but its magic bytes are ${magic_bytes:0:8} (expected ${PNG_MAGIC_HEX})"
        return 1
      fi
      ;;
    *)
      log_error "photo check: $file_path has unsupported extension '.${file_extension}' (the contour stores only jpg and png)"
      return 1
      ;;
  esac
  return 0
}

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Config file: explicit RESTORE_CHECK_CONFIG_FILE, else restore-check.conf
# next to the script (the spare-server convention, mode 600). Optional.
RESTORE_CHECK_CONFIG_FILE="${RESTORE_CHECK_CONFIG_FILE:-$SCRIPT_DIR/restore-check.conf}"

# Snapshot the caller's environment first: variables already exported
# win over the config file (documented precedence).
declare -A SAVED_ENV_VALUES=()
for config_variable in "${CONFIG_VARIABLES[@]}"; do
  if [ -n "${!config_variable+set}" ]; then
    SAVED_ENV_VALUES["$config_variable"]="${!config_variable}"
  fi
done

if [ -f "$RESTORE_CHECK_CONFIG_FILE" ]; then
  # Why `source` and not a line parser: restore-check.sh is a one-shot
  # cron job whose config file is an operator-owned, 600-mode local file
  # holding plain RESTORE_CHECK_* assignments, and the script must stay
  # ONE self-contained file copied to the spare server. The heartbeat
  # check runs every 5 minutes unattended and deliberately parses instead
  # of sourcing (see ops/heartbeat/heartbeat-check.sh) — the two
  # mechanisms differ on purpose.
  # shellcheck source=/dev/null
  source "$RESTORE_CHECK_CONFIG_FILE"
  for config_variable in "${CONFIG_VARIABLES[@]}"; do
    if [ -n "${SAVED_ENV_VALUES[$config_variable]+set}" ]; then
      printf -v "$config_variable" '%s' "${SAVED_ENV_VALUES[$config_variable]}"
    fi
  done
elif [ -n "${RESTORE_CHECK_CONFIG_FILE:-}" ] && [ "${RESTORE_CHECK_CONFIG_FILE}" != "$SCRIPT_DIR/restore-check.conf" ]; then
  log_error "config file not found: $RESTORE_CHECK_CONFIG_FILE"
  exit "$EXIT_CODE_CONFIG_ERROR"
fi

# Apply defaults.
RESTORE_CHECK_SFTP_PORT="${RESTORE_CHECK_SFTP_PORT:-$DEFAULT_SFTP_PORT}"
RESTORE_CHECK_PHOTO_SAMPLE_LIMIT="${RESTORE_CHECK_PHOTO_SAMPLE_LIMIT:-$DEFAULT_PHOTO_SAMPLE_LIMIT}"
RESTORE_CHECK_MAX_SNAPSHOT_AGE_HOURS="${RESTORE_CHECK_MAX_SNAPSHOT_AGE_HOURS:-$DEFAULT_MAX_SNAPSHOT_AGE_HOURS}"
RESTORE_CHECK_HTTP_TIMEOUT_SECONDS="${RESTORE_CHECK_HTTP_TIMEOUT_SECONDS:-$DEFAULT_HTTP_TIMEOUT_SECONDS}"
RESTORE_CHECK_LOCK_FILE="${RESTORE_CHECK_LOCK_FILE:-$DEFAULT_LOCK_FILE}"

# Validate the required contract.
config_error() {
  log_error "$*"
  exit "$EXIT_CODE_CONFIG_ERROR"
}
[ -n "${RESTORE_CHECK_SFTP_HOST:-}" ] || config_error "RESTORE_CHECK_SFTP_HOST is not set (see ops/restore-check/restore-check.conf.example)"
[ -n "${RESTORE_CHECK_SFTP_USER:-}" ] || config_error "RESTORE_CHECK_SFTP_USER is not set (see ops/restore-check/restore-check.conf.example)"
[ -n "${RESTORE_CHECK_REMOTE_DIR:-}" ] || config_error "RESTORE_CHECK_REMOTE_DIR is not set (see ops/restore-check/restore-check.conf.example)"
# The ping URL is REQUIRED even though a failing run does not ping:
# without it the dead-man alert cannot fire at all, which would make
# every failure silent. It is a secret — never logged.
[ -n "${RESTORE_CHECK_PING_URL:-}" ] || config_error "RESTORE_CHECK_PING_URL is not set (the second dead-man check; see ops/restore-check/restore-check.conf.example)"
case "${RESTORE_CHECK_PING_URL}" in
  http://*|https://*) ;;
  *) config_error "RESTORE_CHECK_PING_URL must start with http:// or https://" ;;
esac

# The password may arrive as RESTORE_CHECK_SFTP_PASSWORD (config file)
# or as SSHPASS (caller's environment). sshpass -e reads SSHPASS only,
# so it is exported here and never logged.
if [ -z "${SSHPASS:-}" ] && [ -n "${RESTORE_CHECK_SFTP_PASSWORD:-}" ]; then
  export SSHPASS="$RESTORE_CHECK_SFTP_PASSWORD"
fi
[ -n "${SSHPASS:-}" ] || config_error "SFTP password is not set: RESTORE_CHECK_SFTP_PASSWORD or SSHPASS (never hardcode it; use a 600-mode config file)"

# Sanity: the tunables must be positive integers.
for positive_integer_variable in RESTORE_CHECK_PHOTO_SAMPLE_LIMIT RESTORE_CHECK_MAX_SNAPSHOT_AGE_HOURS RESTORE_CHECK_HTTP_TIMEOUT_SECONDS; do
  case "${!positive_integer_variable}" in
    ''|*[!0-9]*) config_error "$positive_integer_variable must be a positive integer, got: ${!positive_integer_variable}" ;;
  esac
  [ "${!positive_integer_variable}" -ge 1 ] || config_error "$positive_integer_variable must be at least 1"
done

# Required tools: fail fast with the exact packages to install.
for required_tool in sqlite3 sshpass sftp curl flock date mktemp find od sed awk sort head dirname wc tr; do
  command -v "$required_tool" >/dev/null 2>&1 \
    || config_error "required tool not found: $required_tool (on Ubuntu: apt-get install sqlite3 sshpass openssh-client curl coreutils util-linux)"
done

build_sftp_options

# ---------------------------------------------------------------------------
# Locking and temporary workspace (cleaned on EVERY exit path)
# ---------------------------------------------------------------------------

exec 9>"$RESTORE_CHECK_LOCK_FILE" || { log_error "cannot open lock file: $RESTORE_CHECK_LOCK_FILE"; exit "$EXIT_CODE_CONFIG_ERROR"; }
flock -n 9 || fail "another restore-check run is already in progress (lock: $RESTORE_CHECK_LOCK_FILE)"

# The staging area holds the downloaded snapshot and the restored
# database copy. It is removed on every exit path — success, failure,
# or signal — so the spare server stays clean and no snapshot copy
# outlives the run.
STAGING_DIR="$(mktemp -d "${TMPDIR:-/tmp}/account-disks-restore-check.XXXXXX")" \
  || { log_error "cannot create staging directory"; exit "$EXIT_CODE_CONFIG_ERROR"; }
# shellcheck disable=SC2329  # invoked indirectly via the EXIT trap below
cleanup_staging_dir() {
  if [ -n "${STAGING_DIR:-}" ] && [ -d "$STAGING_DIR" ]; then
    rm -rf "$STAGING_DIR"
  fi
}
trap cleanup_staging_dir EXIT

SNAPSHOT_DOWNLOAD_DIR="$STAGING_DIR/snapshot"
RESTORED_DB_DIR="$STAGING_DIR/restore"
mkdir -p "$SNAPSHOT_DOWNLOAD_DIR" "$RESTORED_DB_DIR"

# ---------------------------------------------------------------------------
# Step 1: find the newest snapshot on the remote
# ---------------------------------------------------------------------------

LIST_COMMANDS="$STAGING_DIR/list-sftp.commands"
printf 'ls %s\n' "\"$RESTORE_CHECK_REMOTE_DIR\"" > "$LIST_COMMANDS"

# List the remote directory with the same stdin-feed technique as
# run_sftp_session (see its comment about sftp -b and BatchMode). The
# raw output also contains the echoed "sftp> ..." command lines; the
# snapshot-name pattern filter below discards everything that is not a
# snapshot (same extraction as the backup job's retention step).
LIST_OUTPUT="$(sshpass -e sftp "${SFTP_OPTIONS[@]}" "$RESTORE_CHECK_SFTP_USER@$RESTORE_CHECK_SFTP_HOST" \
  < "$LIST_COMMANDS" 2>/dev/null)"
list_status=$?
if [ "$list_status" -ne 0 ]; then
  fail "remote listing failed (exit $list_status)"
fi

LATEST_SNAPSHOT="$(printf '%s\n' "$LIST_OUTPUT" \
  | awk '{ for (token_index = 1; token_index <= NF; token_index++) print $token_index }' \
  | awk -F/ '{ print $NF }' \
  | grep -E "$SNAPSHOT_NAME_PATTERN" \
  | sort \
  | tail -n 1)"

if [ -z "$LATEST_SNAPSHOT" ]; then
  fail "no snapshot found on the remote ($RESTORE_CHECK_REMOTE_DIR): the backup job has never run or its snapshots were lost"
fi
log "latest snapshot on the remote: $LATEST_SNAPSHOT"

# ---------------------------------------------------------------------------
# Step 2: freshness — the weekly backup must have actually run
# ---------------------------------------------------------------------------

SNAPSHOT_EPOCH_SECONDS="$(snapshot_name_to_epoch_seconds "$LATEST_SNAPSHOT")"
if [ -z "$SNAPSHOT_EPOCH_SECONDS" ]; then
  fail "cannot parse the snapshot timestamp of $LATEST_SNAPSHOT (no working date parser)"
fi
CURRENT_EPOCH_SECONDS="$(date -u '+%s')"
SNAPSHOT_AGE_HOURS=$(( (CURRENT_EPOCH_SECONDS - SNAPSHOT_EPOCH_SECONDS) / SECONDS_PER_HOUR ))
if [ "$SNAPSHOT_AGE_HOURS" -gt "$RESTORE_CHECK_MAX_SNAPSHOT_AGE_HOURS" ]; then
  fail "the latest snapshot $LATEST_SNAPSHOT is ${SNAPSHOT_AGE_HOURS}h old (limit ${RESTORE_CHECK_MAX_SNAPSHOT_AGE_HOURS}h): the weekly backup did not run or failed — verifying it would hide the missed backup"
fi
log "snapshot freshness: ${SNAPSHOT_AGE_HOURS}h old (limit ${RESTORE_CHECK_MAX_SNAPSHOT_AGE_HOURS}h)"

# ---------------------------------------------------------------------------
# Step 3: discover the snapshot content, then download what is needed
# ---------------------------------------------------------------------------

DISCOVERY_COMMANDS="$STAGING_DIR/discovery.commands"
printf 'ls -l %s\n' "\"$RESTORE_CHECK_REMOTE_DIR/$LATEST_SNAPSHOT\"" > "$DISCOVERY_COMMANDS"
DISCOVERY_OUTPUT="$(sshpass -e sftp "${SFTP_OPTIONS[@]}" "$RESTORE_CHECK_SFTP_USER@$RESTORE_CHECK_SFTP_HOST" \
  < "$DISCOVERY_COMMANDS" 2>/dev/null)"
discovery_status=$?
if [ "$discovery_status" -ne 0 ]; then
  fail "cannot list the snapshot directory (exit $discovery_status)"
fi

# Long-format line: permissions first, entry name after the 8th
# whitespace field (names may contain spaces in general). Entries whose
# permissions start with 'd' are directories (same parsing as the
# backup job's retention walk).
snapshot_entry_exists() {
  local entry_name="$1"
  local entry_names
  # Long format: drop the first 8 fields (permissions, owner, size,
  # date), then keep the basename — sftp's `ls -l <path>` prints the
  # path as given, and the echoed "sftp> ..." command line collapses to
  # an empty line that matches nothing.
  entry_names="$(printf '%s\n' "$DISCOVERY_OUTPUT" \
    | awk '{ for (field_index = 1; field_index <= 8; field_index++) $field_index = ""; sub(/^ +/, ""); print }' \
    | awk -F/ '{ print $NF }')"
  # Here-string instead of a pipe: under pipefail, grep -q in a pipe is
  # subject to a broken-pipe race (shellcheck SC2337).
  grep -Fxq "$entry_name" <<< "$entry_names"
}

if ! snapshot_entry_exists "$DATABASE_FILE_NAME"; then
  fail "snapshot $LATEST_SNAPSHOT contains no $DATABASE_FILE_NAME — the snapshot is broken"
fi
MARKER_PRESENT=0
if snapshot_entry_exists "$MARKER_FILE_NAME"; then
  MARKER_PRESENT=1
fi
MANIFEST_PRESENT=0
if snapshot_entry_exists "$MANIFEST_FILE_NAME"; then
  MANIFEST_PRESENT=1
fi
PHOTOS_PRESENT=0
if snapshot_entry_exists "$PHOTOS_DIR_NAME"; then
  PHOTOS_PRESENT=1
fi

# The snapshot's `env` file is deliberately NOT downloaded: the check
# needs no secrets beyond the connection itself, and the staging area
# must not hold a second copy of the deployment .env.
DOWNLOAD_COMMANDS="$STAGING_DIR/download.commands"
{
  printf 'cd %s\n' "\"$RESTORE_CHECK_REMOTE_DIR/$LATEST_SNAPSHOT\""
  printf 'get %s %s\n' "\"$DATABASE_FILE_NAME\"" "\"$SNAPSHOT_DOWNLOAD_DIR/$DATABASE_FILE_NAME\""
  if [ "$MARKER_PRESENT" -eq 1 ]; then
    printf 'get %s %s\n' "\"$MARKER_FILE_NAME\"" "\"$SNAPSHOT_DOWNLOAD_DIR/$MARKER_FILE_NAME\""
  fi
  if [ "$MANIFEST_PRESENT" -eq 1 ]; then
    printf 'get %s %s\n' "\"$MANIFEST_FILE_NAME\"" "\"$SNAPSHOT_DOWNLOAD_DIR/$MANIFEST_FILE_NAME\""
  fi
  if [ "$PHOTOS_PRESENT" -eq 1 ]; then
    # Recursive download of the photos tree (sftp `get -r`).
    printf 'get -r %s %s\n' "\"$PHOTOS_DIR_NAME\"" "\"$SNAPSHOT_DOWNLOAD_DIR/$PHOTOS_DIR_NAME\""
  fi
} > "$DOWNLOAD_COMMANDS"

run_sftp_session "$DOWNLOAD_COMMANDS" "download snapshot $LATEST_SNAPSHOT" \
  || fail "snapshot download failed"
log "snapshot downloaded to the staging area"

# ---------------------------------------------------------------------------
# Step 4: the marker file — valid per the backup-mark.ts convention
# ---------------------------------------------------------------------------

if [ "$MARKER_PRESENT" -ne 1 ]; then
  fail "snapshot $LATEST_SNAPSHOT contains no $MARKER_FILE_NAME — the backup job did not finish a run"
fi
MARKER_CONTENT="$(tr -d '[:space:]' < "$SNAPSHOT_DOWNLOAD_DIR/$MARKER_FILE_NAME")"
if ! grep -Eq "$MARKER_TIMESTAMP_PATTERN" <<< "$MARKER_CONTENT"; then
  fail "marker file $MARKER_FILE_NAME holds '$MARKER_CONTENT', which is not a UTC ISO 8601 instant (convention: server/src/domain/backup-mark.ts)"
fi
if ! marker_instant_is_calendar_valid "$MARKER_CONTENT"; then
  fail "marker file $MARKER_FILE_NAME holds '$MARKER_CONTENT', a calendar-invalid instant (the CRM's reader would answer null)"
fi
log "marker file valid: $MARKER_CONTENT"

# ---------------------------------------------------------------------------
# Step 5: database integrity — copy to a temp location, PRAGMA integrity_check
# ---------------------------------------------------------------------------

RESTORED_DB_PATH="$RESTORED_DB_DIR/$DATABASE_FILE_NAME"
cp "$SNAPSHOT_DOWNLOAD_DIR/$DATABASE_FILE_NAME" "$RESTORED_DB_PATH" \
  || fail "cannot copy the snapshot database to the temporary restore location"
INTEGRITY_RESULT="$(sqlite3 "$RESTORED_DB_PATH" 'PRAGMA integrity_check;')" \
  || fail "sqlite3 cannot open the restored database copy (is the file a valid SQLite database?)"
if [ "$INTEGRITY_RESULT" != "ok" ]; then
  fail "PRAGMA integrity_check failed on the restored database: $INTEGRITY_RESULT"
fi
log "database integrity: ok (restored copy at the temporary location)"

# ---------------------------------------------------------------------------
# Step 6: record counts — full comparison against the manifest, or an
# honest degraded mode for snapshots that predate it (ticket #64)
# ---------------------------------------------------------------------------

# Lists every non-system table of a database, alphabetical.
list_database_tables() {
  local database_path="$1"
  sqlite3 "$database_path" \
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
}

# Full mode: every table of the restored database must match the
# manifest baseline exactly; a table missing from the manifest is a
# contract violation (the backup job writes every table).
compare_record_counts_with_manifest() {
  local database_path="$1"
  local manifest_path="$2"
  local mismatch_count=0
  local table_name expected_count actual_count

  local manifest_snapshot_name
  manifest_snapshot_name="$(read_manifest_snapshot_name "$manifest_path")"
  if [ "$manifest_snapshot_name" != "$LATEST_SNAPSHOT" ]; then
    log_error "manifest snapshotName is '$manifest_snapshot_name', expected '$LATEST_SNAPSHOT' — wrong baseline"
    return 1
  fi

  while IFS= read -r table_name; do
    [ -n "$table_name" ] || continue
    expected_count="$(read_manifest_number "$manifest_path" "$table_name")"
    if [ -z "$expected_count" ]; then
      log_error "record count: table '$table_name' is missing from the manifest — contract violation"
      mismatch_count=$((mismatch_count + 1))
      continue
    fi
    actual_count="$(sqlite3 "$database_path" "SELECT COUNT(*) FROM \"$table_name\";")" \
      || { log_error "record count: cannot count rows of table '$table_name'"; mismatch_count=$((mismatch_count + 1)); continue; }
    if [ "$actual_count" != "$expected_count" ]; then
      log_error "record count: table '$table_name' restored $actual_count rows, manifest expects $expected_count"
      mismatch_count=$((mismatch_count + 1))
    else
      log "record count: table '$table_name' — $actual_count rows, matches the manifest"
    fi
  done < <(list_database_tables "$database_path")

  return "$mismatch_count"
}

# Degraded mode for snapshots without a manifest: no baseline exists,
# so the honest check is integrity ok (already done) + non-zero counts
# on the core tables. The log says loudly that the full comparison was
# impossible, so nobody mistakes this for the full check.
run_degraded_record_count_check() {
  local database_path="$1"
  local degraded_failure=0
  local core_table core_table_count

  log "DEGRADED MODE: the snapshot carries no $MANIFEST_FILE_NAME (it predates ticket #64) — the full record-count comparison is IMPOSSIBLE; checking integrity (done) + non-empty core tables"
  for core_table in $CORE_TABLES_FOR_DEGRADED_CHECK; do
    core_table_count="$(sqlite3 "$database_path" "SELECT COUNT(*) FROM \"$core_table\";" 2>/dev/null)" || core_table_count=""
    if [ -z "$core_table_count" ]; then
      log_error "degraded check: core table '$core_table' does not exist in the restored database"
      degraded_failure=1
    elif [ "$core_table_count" -eq 0 ]; then
      log_error "degraded check: core table '$core_table' is empty — on a system in use every core table holds rows"
      degraded_failure=1
    else
      log "degraded check: core table '$core_table' — $core_table_count rows (non-zero)"
    fi
  done
  return "$degraded_failure"
}

# Photo baseline comparison (full mode only): the manifest's file count
# and total bytes must match the downloaded photos tree.
compare_photo_baseline_with_manifest() {
  local manifest_path="$1"
  local expected_file_count expected_total_bytes
  local actual_file_count actual_total_bytes

  expected_file_count="$(read_manifest_number "$manifest_path" 'fileCount')"
  expected_total_bytes="$(read_manifest_number "$manifest_path" 'totalBytes')"
  if [ -z "$expected_file_count" ] || [ -z "$expected_total_bytes" ]; then
    log_error "photo baseline: the manifest has no photos.fileCount/totalBytes — contract violation"
    return 1
  fi

  actual_file_count=0
  actual_total_bytes=0
  if [ -d "$SNAPSHOT_DOWNLOAD_DIR/$PHOTOS_DIR_NAME" ]; then
    actual_file_count="$(find "$SNAPSHOT_DOWNLOAD_DIR/$PHOTOS_DIR_NAME" -type f | grep -c '')"
    actual_total_bytes="$(find "$SNAPSHOT_DOWNLOAD_DIR/$PHOTOS_DIR_NAME" -type f -printf '%s\n' 2>/dev/null \
      | awk '{ total += $1 } END { print total + 0 }')"
    if [ -z "$actual_total_bytes" ]; then
      # BSD find (workstation demos): sum per-file sizes, skipping the
      # batch "total" lines (uuid-named files can never be "total").
      actual_total_bytes="$(find "$SNAPSHOT_DOWNLOAD_DIR/$PHOTOS_DIR_NAME" -type f -exec wc -c {} + 2>/dev/null \
        | awk '$2 != "total" { total += $1 } END { print total + 0 }')"
    fi
  fi

  if [ "$actual_file_count" != "$expected_file_count" ] || [ "$actual_total_bytes" != "$expected_total_bytes" ]; then
    log_error "photo baseline: snapshot has $actual_file_count files / $actual_total_bytes bytes, manifest expects $expected_file_count files / $expected_total_bytes bytes"
    return 1
  fi
  log "photo baseline: $actual_file_count files / $actual_total_bytes bytes — matches the manifest"
  return 0
}

if [ "$MANIFEST_PRESENT" -eq 1 ]; then
  compare_record_counts_with_manifest "$RESTORED_DB_PATH" "$SNAPSHOT_DOWNLOAD_DIR/$MANIFEST_FILE_NAME" \
    || fail "record-count comparison against the manifest failed"
  compare_photo_baseline_with_manifest "$SNAPSHOT_DOWNLOAD_DIR/$MANIFEST_FILE_NAME" \
    || fail "photo baseline comparison failed"
else
  run_degraded_record_count_check "$RESTORED_DB_PATH" \
    || fail "degraded record-count check failed (see the degraded-mode lines above)"
fi

# ---------------------------------------------------------------------------
# Step 7: selective photo opening — sample, size, magic bytes
# ---------------------------------------------------------------------------

if [ "$PHOTOS_PRESENT" -ne 1 ]; then
  # Without a manifest there is no way to know whether photos SHOULD
  # exist; with one, fileCount 0 already passed above. Log honestly.
  log "photos: the snapshot carries no $PHOTOS_DIR_NAME directory — nothing to sample"
else
  SAMPLED_TOTAL=0
  VERIFIED_TOTAL=0
  PHOTO_FAILURE_FOUND=0
  declare -A SAMPLED_COUNT_BY_DIRECTORY=()
  photo_file_path=""
  photo_directory_path=""
  sampled_count_in_directory=0

  # Sorted walk: deterministic sample order across runs. Each
  # subdirectory contributes at most RESTORE_CHECK_PHOTO_SAMPLE_LIMIT
  # files (all of them when it holds fewer).
  while IFS= read -r photo_file_path; do
    [ -n "$photo_file_path" ] || continue
    photo_directory_path="$(dirname "$photo_file_path")"
    sampled_count_in_directory="${SAMPLED_COUNT_BY_DIRECTORY[$photo_directory_path]:-0}"
    if [ "$sampled_count_in_directory" -ge "$RESTORE_CHECK_PHOTO_SAMPLE_LIMIT" ]; then
      continue
    fi
    SAMPLED_COUNT_BY_DIRECTORY["$photo_directory_path"]=$((sampled_count_in_directory + 1))
    SAMPLED_TOTAL=$((SAMPLED_TOTAL + 1))
    if verify_photo_file_opens "$photo_file_path"; then
      VERIFIED_TOTAL=$((VERIFIED_TOTAL + 1))
    else
      PHOTO_FAILURE_FOUND=1
    fi
  done < <(find "$SNAPSHOT_DOWNLOAD_DIR/$PHOTOS_DIR_NAME" -type f | sort)

  if [ "$PHOTO_FAILURE_FOUND" -ne 0 ]; then
    fail "photo sampling failed: $((SAMPLED_TOTAL - VERIFIED_TOTAL)) of $SAMPLED_TOTAL sampled files did not open (see the ERROR lines above)"
  fi
  log "photos sampled: $VERIFIED_TOTAL of $SAMPLED_TOTAL files opened, non-empty, magic bytes match their extension (limit: $RESTORE_CHECK_PHOTO_SAMPLE_LIMIT per subdirectory)"
fi

# ---------------------------------------------------------------------------
# Step 8: the dead-man ping — sent ONLY when every check passed
# ---------------------------------------------------------------------------

# The second dead-man check (same healthchecks.io model as ticket #65,
# a SEPARATE check with its own ping URL): the service emails the same
# technical channel when this weekly ping stops arriving. A failed run
# above deliberately skips the ping so the alert fires. The ping URL is
# a secret and is never logged. The ~15 curl-and-check lines below are
# deliberately near-identical to send_heartbeat_ping in
# ops/heartbeat/heartbeat-check.sh — the two scripts are deployed to
# separate machines as self-contained single files, so the small
# duplication is an accepted trade-off (docs/restore-check.md).
PING_HTTP_CODE="$(curl --silent \
  --max-time "$RESTORE_CHECK_HTTP_TIMEOUT_SECONDS" \
  --output /dev/null \
  --write-out '%{http_code}' \
  "$RESTORE_CHECK_PING_URL")"
ping_curl_status=$?
if [ "$ping_curl_status" -ne 0 ]; then
  log_error "the ping request to the restore-check service failed (curl exit code $ping_curl_status); the service will alert after its grace period"
  exit "$EXIT_CODE_CHECK_FAILED"
fi
case "$PING_HTTP_CODE" in
  2??) ;;
  *)
    log_error "the restore-check service answered HTTP $PING_HTTP_CODE instead of 2xx; the ping may not have been recorded and the service will alert after its grace period"
    exit "$EXIT_CODE_CHECK_FAILED"
    ;;
esac
log "restore check passed: snapshot $LATEST_SNAPSHOT verified; the dead-man ping was sent (HTTP $PING_HTTP_CODE)"
exit "$EXIT_CODE_SUCCESS"