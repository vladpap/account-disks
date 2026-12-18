#!/usr/bin/env bash
#
# Weekly backup of the account-disks data to the firm's file server
# over SFTP (ticket #63, spec #21, decision #14).
#
# What one run does, in order:
#
#   1. Takes a consistent copy of the SQLite database with the online
#      backup API (`sqlite3 <db> ".backup <tmp>"`). Justification for
#      this consistency method: the API is built for exactly this
#      problem — it produces a complete, checkpointed, self-contained
#      database while the live process keeps writing, without stopping
#      the contour. Copying the raw file could ship a torn page mix;
#      the -wal/-shm companions are deliberately NOT shipped, because
#      they are not the source of truth and would confuse a restore.
#   2. Uploads one timestamped snapshot directory to the remote:
#      the database copy, the photos tree, the deployment .env, the
#      current marker file, and a manifest.json baseline (per-table
#      record counts of the snapshot plus the photo file count and
#      total photo bytes — ticket #64's restore check compares the
#      restored data against it; see the manifest step below and
#      docs/backup.md).
#   3. Applies retention: keeps the BACKUP_RETENTION_COUNT most
#      recent snapshots on the remote and deletes older ones.
#   4. Only after all of the above succeeds, rewrites the marker file
#      <dataDir>/last-backup.txt (single line, UTC ISO 8601 + newline —
#      the convention pinned by server/src/domain/backup-mark.ts and
#      read by GET /api/system-status/backup).
#
# Failure semantics: any failed step exits non-zero and prints one
# clear log line to stderr; the marker is NOT touched, so the CRM
# keeps honestly showing the previous mark (or «no backups»). The
# script only reads/copies the live data — it never mutates the live
# database (the .backup command reads it). A concurrent run is
# excluded by a flock lock file.
#
# Credentials: SFTP login + password (decision #14). The password is
# never hardcoded, never logged, and never passed on the command line
# (visible in `ps`); it travels through the SSHPASS environment
# variable that `sshpass -e` reads. Sources, in precedence order:
# the caller's environment, then the optional config file
# (BACKUP_CONFIG_FILE, default: backup.env next to this script,
# mode 600 — see backup.env.example).
#
# Requirements on the machine running this script (the VPS):
#   bash, flock, sqlite3 (apt: sqlite3), sshpass (apt: sshpass),
#   sftp/ssh from OpenSSH. Installed once during VPS setup; see
#   docs/backup.md for the crontab line and the full install steps.
#
# Exit codes: 0 on success, 1 on any failure (missing config, tool,
# lock conflict, transfer error, retention error, marker write error).

set -u
set -o pipefail

# ---------------------------------------------------------------------------
# Named constants (no magic numbers in the logic below)
# ---------------------------------------------------------------------------

# How many snapshots to keep on the remote (decision #14: 12 weeks).
DEFAULT_RETENTION_COUNT=12

# Standard SFTP port when BACKUP_SFTP_PORT is not set.
DEFAULT_SFTP_PORT=22

# Snapshot directory naming: UTC timestamp `YYYYMMDDTHHMMSSZ`. Fixed
# width and zero-padded, so plain lexicographic order equals chronological
# order; retention filters remote entries with this pattern.
SNAPSHOT_NAME_PATTERN='^[0-9]{8}T[0-9]{6}Z$'

# Marker file convention (server/src/domain/backup-mark.ts): the file
# lives directly in the data directory and holds one UTC ISO 8601 line.
MARKER_FILE_NAME='last-backup.txt'
MARKER_TIMESTAMP_FORMAT='%Y-%m-%dT%H:%M:%S.000Z'

# Snapshot manifest (ticket #64): a baseline file written INTO every
# snapshot so the weekly restore-verification job can compare the
# restored database's record counts against the state at backup time.
# The format is documented in docs/backup.md and parsed by
# ops/restore-check/restore-check.sh — keep the one-key-per-line JSON
# layout stable.
MANIFEST_FILE_NAME='manifest.json'

# Network guards so a dead server can never hang the weekly job.
SFTP_CONNECT_TIMEOUT_SECONDS=30
SFTP_KEEPALIVE_INTERVAL_SECONDS=15
SFTP_KEEPALIVE_MAX_PROBES=4

# Lock file used to exclude overlapping runs.
DEFAULT_LOCK_FILE='/tmp/account-disks-backup.lock'

# Production paths from docs/deployment.md (deployment directory
# /opt/account-disks, data bind mount ./data -> /data in the container).
DEFAULT_DATA_DIR='/opt/account-disks/data'
DEFAULT_APP_ENV_FILE='/opt/account-disks/.env'

# Every configuration variable this script understands. The config file
# is sourced only for variables the caller's environment has NOT already
# set, so exported environment always wins over the file.
CONFIG_VARIABLES=(
  BACKUP_SFTP_HOST
  BACKUP_SFTP_PORT
  BACKUP_SFTP_USER
  BACKUP_SFTP_PASSWORD
  BACKUP_REMOTE_DIR
  BACKUP_RETENTION_COUNT
  BACKUP_DATA_DIR
  BACKUP_DATABASE_FILE
  BACKUP_PHOTOS_DIR
  BACKUP_APP_ENV_FILE
  BACKUP_KNOWN_HOSTS_FILE
  BACKUP_LOCK_FILE
  BACKUP_CONFIG_FILE
)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
#
# The log/fail helpers, the SFTP option builder, the run_sftp_session
# wrapper, and the snapshot-name awk parse below are intentionally
# near-identical to ops/restore-check/restore-check.sh. Both scripts
# run on separate machines (this one on the VPS, restore-check on a
# spare server) and each is documented as ONE self-contained file to
# copy, so a shared library would turn a 1-file copy into a 2-file copy
# on two machines. The duplication is an accepted trade-off; the shared
# contract constants (snapshot naming, manifest layout, marker format)
# are the drift risk to watch — if the snapshot format changes, update
# both scripts together (docs/backup.md is the documented contract).

# Prints one timestamped log line to stdout. Cron captures stdout and
# stderr into the backup log (docs/backup.md).
# Arguments: the message.
log() {
  printf '%s [backup] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"
}

# Prints one timestamped error line to stderr (the cron-capturable
# failure signal required by the ticket).
# Arguments: the message.
log_error() {
  printf '%s [backup] ERROR: %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*" >&2
}

# Aborts the run with an error log line and exit code 1. The marker file
# is never reached on this path, so the CRM keeps its honest state.
# Arguments: the message describing what failed.
fail() {
  log_error "$*"
  exit 1
}

# Builds the sshpass+sftp option array with the shared network guards
# and host-key policy (accept-new: trust-on-first-use, documented in
# docs/backup.md). Uses SSHPASS from the environment — never the
# command line.
# Globals read: SSHPASS, BACKUP_SFTP_PORT, BACKUP_KNOWN_HOSTS_FILE.
# Returns: nothing (populates SFTP_OPTIONS).
build_sftp_options() {
  SFTP_OPTIONS=(
    -P "$BACKUP_SFTP_PORT"
    -oConnectTimeout="$SFTP_CONNECT_TIMEOUT_SECONDS"
    -oServerAliveInterval="$SFTP_KEEPALIVE_INTERVAL_SECONDS"
    -oServerAliveCountMax="$SFTP_KEEPALIVE_MAX_PROBES"
    -oStrictHostKeyChecking=accept-new
  )
  if [ -n "${BACKUP_KNOWN_HOSTS_FILE:-}" ]; then
    SFTP_OPTIONS+=(-oUserKnownHostsFile="$BACKUP_KNOWN_HOSTS_FILE")
  fi
}

# Runs one sftp session against the remote, feeding the commands from
# a file via stdin. Why stdin and NOT sftp's -b batch mode: -b forces
# ssh into BatchMode, which skips password authentication entirely —
# verified against a real server (the client then tries publickey only
# and fails). Piping commands into stdin keeps the interactive
# authentication path alive, which is exactly what sshpass needs for
# the login+password scheme of decision #14.
# Arguments: the command file path, and a human-readable description of
#   the session (used in log lines only).
# Returns: sftp's exit code.
run_sftp_session() {
  local command_file="$1"
  local description="$2"
  sshpass -e sftp "${SFTP_OPTIONS[@]}" "$BACKUP_SFTP_USER@$BACKUP_SFTP_HOST" \
    < "$command_file"
  local status=$?
  if [ "$status" -ne 0 ]; then
    log_error "sftp session failed ($description): exit $status"
  fi
  return "$status"
}

# Deletes one remote directory tree using pure SFTP commands. Why a
# walk: sftp has no recursive delete — `rm` removes exactly one file
# and `rmdir` only empty directories (verified against a real server).
# The walk lists each directory with `ls -l` (the long format separates
# files from directories), removes its files in one session, queues its
# subdirectories, and finally rmdir's every visited directory in
# reverse discovery order, so children are always gone before their
# parent.
# Arguments: the root directory path to delete (must exist).
# Returns: 0 when the tree is gone; non-zero when any session failed.
delete_remote_directory_tree() {
  local root_directory="$1"
  local -a pending_directories=("$root_directory")
  local -a visited_directories=()
  local current_directory

  while [ "${#pending_directories[@]}" -gt 0 ]; do
    current_directory="${pending_directories[0]}"
    pending_directories=("${pending_directories[@]:1}")
    visited_directories+=("$current_directory")

    local listing_command_file="$STAGING_DIR/retention-ls.commands"
    printf 'ls -l %s\n' "\"$current_directory\"" > "$listing_command_file"
    local directory_listing
    directory_listing="$(sshpass -e sftp "${SFTP_OPTIONS[@]}" \
      "$BACKUP_SFTP_USER@$BACKUP_SFTP_HOST" < "$listing_command_file" 2>/dev/null)"
    local listing_status=$?
    if [ "$listing_status" -ne 0 ]; then
      log_error "retention: listing $current_directory failed (exit $listing_status)"
      return 1
    fi

    # Long-format line: permissions first, entry name after the 8th
    # whitespace field (names may contain spaces in general). Entries
    # whose permissions start with 'd' are directories.
    local listing_line entry_permissions entry_name
    local -a file_paths_in_directory=()
    while IFS= read -r listing_line; do
      case "$listing_line" in
        sftp\>*|total\ *|'') continue ;;
      esac
      entry_permissions="${listing_line%% *}"
      entry_name="$(printf '%s' "$listing_line" \
        | awk '{ for (field_index = 1; field_index <= 8; field_index++) $field_index = ""; sub(/^ +/, ""); print }')"
      case "$entry_name" in
        .|..) continue ;;
      esac
      if [ "${entry_permissions#d}" != "$entry_permissions" ]; then
        pending_directories+=("$current_directory/$entry_name")
      else
        file_paths_in_directory+=("$current_directory/$entry_name")
      fi
    done <<< "$directory_listing"

    if [ "${#file_paths_in_directory[@]}" -gt 0 ]; then
      local remove_command_file="$STAGING_DIR/retention-rm.commands"
      : > "$remove_command_file"
      local file_path
      for file_path in "${file_paths_in_directory[@]}"; do
        printf 'rm %s\n' "\"$file_path\"" >> "$remove_command_file"
      done
      run_sftp_session "$remove_command_file" \
        "retention: remove files in $current_directory" || return 1
    fi
  done

  local rmdir_command_file="$STAGING_DIR/retention-rmdir.commands"
  : > "$rmdir_command_file"
  local reverse_index
  for (( reverse_index = ${#visited_directories[@]} - 1; reverse_index >= 0; reverse_index-- )); do
    printf 'rmdir %s\n' "\"${visited_directories[reverse_index]}\"" >> "$rmdir_command_file"
  done
  run_sftp_session "$rmdir_command_file" "retention: remove emptied directories" || return 1
}

# Writes the snapshot manifest (ticket #64): a small JSON baseline that
# the weekly restore-verification job (ops/restore-check/restore-check.sh)
# compares the restored snapshot against. It records, for the snapshot
# content just prepared:
#
#   - recordCounts: one row count per non-system table of the consistent
#     database copy (the same sqlite3 CLI used for ".backup" above), so
#     the counts always describe exactly what ships in the snapshot;
#   - photos: the file count and total bytes of the photos tree.
#
# The JSON layout is one key per line and is parsed by the restore check
# with sed — keep it stable (contract documented in docs/backup.md).
# Snapshots created before this change carry NO manifest; the restore
# check then falls back to a degraded mode (docs/restore-check.md).
#
# Arguments: $1 = manifest file path to write, $2 = snapshot directory
#   name, $3 = consistent database copy path, $4 = photos directory
#   (may not exist — then the photo counts are zero).
# Returns: 0 on success; the run aborts via fail() on any sqlite3 error.
build_snapshot_manifest() {
  local manifest_path="$1"
  local snapshot_name="$2"
  local database_copy_path="$3"
  local photos_directory_path="$4"

  # One row count per non-system table, alphabetical (the query orders
  # by name). Table names come from sqlite_master of the copy the
  # manifest describes, so they can never drift from the snapshot.
  local table_name_list
  table_name_list="$(sqlite3 "$database_copy_path" \
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")" \
    || fail "sqlite3 failed to list tables of the snapshot copy"

  local -a record_count_entries=()
  local table_name table_row_count
  while IFS= read -r table_name; do
    [ -n "$table_name" ] || continue
    table_row_count="$(sqlite3 "$database_copy_path" \
      "SELECT COUNT(*) FROM \"$table_name\";")" \
      || fail "sqlite3 failed to count rows of table $table_name"
    record_count_entries+=("    \"$table_name\": $table_row_count")
  done <<< "$table_name_list"

  if [ "${#record_count_entries[@]}" -eq 0 ]; then
    fail "the snapshot database copy contains no tables — refusing to write an empty manifest"
  fi

  # Photo file count and total bytes. GNU find (the VPS) reports sizes
  # with -printf; BSD find (workstation demos) has no -printf, so fall
  # back to wc -c and skip the batch "total" lines it prints. A file
  # literally named "total" would defeat that filter — impossible for
  # the uuid-named photo tree the contour writes.
  local photo_file_count=0
  local photo_total_bytes=0
  if [ -d "$photos_directory_path" ]; then
    photo_file_count="$(find "$photos_directory_path" -type f | grep -c '')"
    photo_total_bytes="$(find "$photos_directory_path" -type f -printf '%s\n' 2>/dev/null \
      | awk '{ total += $1 } END { print total + 0 }')"
    if [ -z "$photo_total_bytes" ]; then
      photo_total_bytes="$(find "$photos_directory_path" -type f -exec wc -c {} + 2>/dev/null \
        | awk '$2 != "total" { total += $1 } END { print total + 0 }')"
    fi
    [ -n "$photo_total_bytes" ] || fail "cannot measure the photos tree: $photos_directory_path"
  fi

  local record_count_body
  record_count_body="$(printf '%s,\n' "${record_count_entries[@]}" | sed '$ s/,$//')"

  {
    printf '{\n'
    printf '  "generatedAt": "%s",\n' "$(date -u +"$MARKER_TIMESTAMP_FORMAT")"
    printf '  "snapshotName": "%s",\n' "$snapshot_name"
    printf '  "recordCounts": {\n'
    printf '%s\n' "$record_count_body"
    printf '  },\n'
    printf '  "photos": {\n'
    printf '    "fileCount": %s,\n' "$photo_file_count"
    printf '    "totalBytes": %s\n' "$photo_total_bytes"
    printf '  }\n'
    printf '}\n'
  } > "$manifest_path"
}

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Config file: explicit BACKUP_CONFIG_FILE, else backup.env next to the
# script (the VPS convention, mode 600). Optional.
BACKUP_CONFIG_FILE="${BACKUP_CONFIG_FILE:-$SCRIPT_DIR/backup.env}"

# Snapshot the caller's environment first: variables already exported
# win over the config file (documented precedence).
declare -A SAVED_ENV_VALUES=()
for config_variable in "${CONFIG_VARIABLES[@]}"; do
  if [ -n "${!config_variable+set}" ]; then
    SAVED_ENV_VALUES["$config_variable"]="${!config_variable}"
  fi
done

if [ -f "$BACKUP_CONFIG_FILE" ]; then
  # Why `source` and not a line parser: backup.sh is a one-shot cron job
  # whose config file is an operator-owned, 600-mode local file holding
  # plain BACKUP_* assignments (ops/backup/backup.env.example), and the
  # script must stay ONE self-contained file copied to the VPS. The
  # heartbeat check runs every 5 minutes unattended and deliberately
  # parses instead of sourcing (see ops/heartbeat/heartbeat-check.sh) —
  # the two mechanisms differ on purpose (docs/backup.md).
  # shellcheck source=/dev/null
  source "$BACKUP_CONFIG_FILE"
  for config_variable in "${CONFIG_VARIABLES[@]}"; do
    if [ -n "${SAVED_ENV_VALUES[$config_variable]+set}" ]; then
      printf -v "$config_variable" '%s' "${SAVED_ENV_VALUES[$config_variable]}"
    fi
  done
elif [ -n "${BACKUP_CONFIG_FILE:-}" ] && [ "${BACKUP_CONFIG_FILE}" != "$SCRIPT_DIR/backup.env" ]; then
  fail "config file not found: $BACKUP_CONFIG_FILE"
fi

# Apply defaults and validate the required contract.
BACKUP_SFTP_PORT="${BACKUP_SFTP_PORT:-$DEFAULT_SFTP_PORT}"
BACKUP_RETENTION_COUNT="${BACKUP_RETENTION_COUNT:-$DEFAULT_RETENTION_COUNT}"
BACKUP_DATA_DIR="${BACKUP_DATA_DIR:-$DEFAULT_DATA_DIR}"
BACKUP_APP_ENV_FILE="${BACKUP_APP_ENV_FILE:-$DEFAULT_APP_ENV_FILE}"
BACKUP_DATABASE_FILE="${BACKUP_DATABASE_FILE:-$BACKUP_DATA_DIR/disks.db}"
BACKUP_PHOTOS_DIR="${BACKUP_PHOTOS_DIR:-$BACKUP_DATA_DIR/photos}"
BACKUP_LOCK_FILE="${BACKUP_LOCK_FILE:-$DEFAULT_LOCK_FILE}"

[ -n "${BACKUP_SFTP_HOST:-}" ] || fail "BACKUP_SFTP_HOST is not set (see ops/backup/backup.env.example)"
[ -n "${BACKUP_SFTP_USER:-}" ] || fail "BACKUP_SFTP_USER is not set (see ops/backup/backup.env.example)"
[ -n "${BACKUP_REMOTE_DIR:-}" ] || fail "BACKUP_REMOTE_DIR is not set (see ops/backup/backup.env.example)"

# The password may arrive as BACKUP_SFTP_PASSWORD (config file) or as
# SSHPASS (caller's environment). sshpass -e reads SSHPASS only, so it
# is exported here and never logged.
if [ -z "${SSHPASS:-}" ] && [ -n "${BACKUP_SFTP_PASSWORD:-}" ]; then
  export SSHPASS="$BACKUP_SFTP_PASSWORD"
fi
[ -n "${SSHPASS:-}" ] || fail "SFTP password is not set: BACKUP_SFTP_PASSWORD or SSHPASS (never hardcode it; use a 600-mode config file)"

# Sanity: the retention count must be a positive integer.
case "$BACKUP_RETENTION_COUNT" in
  ''|*[!0-9]*) fail "BACKUP_RETENTION_COUNT must be a positive integer, got: $BACKUP_RETENTION_COUNT" ;;
esac
[ "$BACKUP_RETENTION_COUNT" -ge 1 ] || fail "BACKUP_RETENTION_COUNT must be at least 1"

# Required tools: fail fast with the exact package to install.
for required_tool in sqlite3 sshpass sftp flock date mktemp; do
  command -v "$required_tool" >/dev/null 2>&1 \
    || fail "required tool not found: $required_tool (install it; on Ubuntu: apt-get install sqlite3 sshpass openssh-client util-linux)"
done

# Required inputs must exist before any remote work starts.
[ -d "$BACKUP_DATA_DIR" ] || fail "data directory not found: $BACKUP_DATA_DIR"
[ -f "$BACKUP_DATABASE_FILE" ] || fail "database file not found: $BACKUP_DATABASE_FILE"
[ -f "$BACKUP_APP_ENV_FILE" ] || fail "application .env not found: $BACKUP_APP_ENV_FILE"

build_sftp_options

# ---------------------------------------------------------------------------
# Locking: one backup at a time
# ---------------------------------------------------------------------------

exec 9>"$BACKUP_LOCK_FILE" || fail "cannot open lock file: $BACKUP_LOCK_FILE"
flock -n 9 || fail "another backup run is already in progress (lock: $BACKUP_LOCK_FILE)"

# ---------------------------------------------------------------------------
# Step 1: consistent database copy (sqlite3 online backup API)
# ---------------------------------------------------------------------------

STAGING_DIR="$(mktemp -d)" || fail "cannot create staging directory"
trap 'rm -rf "$STAGING_DIR"' EXIT

CONSISTENT_DB_PATH="$STAGING_DIR/disks.db"
sqlite3 "$BACKUP_DATABASE_FILE" ".backup '$CONSISTENT_DB_PATH'" \
  || fail "sqlite3 .backup failed on $BACKUP_DATABASE_FILE (is the sqlite3 CLI installed and the file readable?)"
[ -s "$CONSISTENT_DB_PATH" ] || fail "sqlite3 .backup produced an empty database copy"
log "database copy taken: $(basename "$CONSISTENT_DB_PATH") ($(wc -c < "$CONSISTENT_DB_PATH" | tr -d ' ') bytes)"

# ---------------------------------------------------------------------------
# Step 2: upload one timestamped snapshot to the remote
# ---------------------------------------------------------------------------

SNAPSHOT_NAME="$(date -u '+%Y%m%dT%H%M%SZ')"
SNAPSHOT_REMOTE_PATH="$BACKUP_REMOTE_DIR/$SNAPSHOT_NAME"

# The manifest baseline (ticket #64) is computed from the snapshot
# content prepared above — the consistent database copy and the photos
# tree — and ships inside the snapshot itself.
MANIFEST_PATH="$STAGING_DIR/$MANIFEST_FILE_NAME"
build_snapshot_manifest "$MANIFEST_PATH" "$SNAPSHOT_NAME" \
  "$CONSISTENT_DB_PATH" "$BACKUP_PHOTOS_DIR"
log "snapshot manifest written: per-table record counts + photo file count/bytes"

UPLOAD_COMMANDS="$STAGING_DIR/upload-sftp.commands"
{
  # Enter the remote base directory (must already exist — created once
  # during VPS setup, docs/backup.md), then the fresh snapshot dir.
  printf 'cd %s\n' "\"$BACKUP_REMOTE_DIR\""
  printf 'mkdir %s\n' "\"$SNAPSHOT_NAME\""
  printf 'cd %s\n' "\"$SNAPSHOT_NAME\""
  printf 'put %s %s\n' "\"$CONSISTENT_DB_PATH\"" '"disks.db"'
  printf 'put %s %s\n' "\"$BACKUP_APP_ENV_FILE\"" '"env"'
  # The restore-verification baseline (ticket #64): lives inside the
  # snapshot so verification needs no second source of truth.
  printf 'put %s %s\n' "\"$MANIFEST_PATH\"" "\"$MANIFEST_FILE_NAME\""
  # The marker file is part of the data directory; ship it as-is (it
  # holds the PREVIOUS run's mark at this point).
  if [ -f "$BACKUP_DATA_DIR/$MARKER_FILE_NAME" ]; then
    printf 'put %s %s\n' "\"$BACKUP_DATA_DIR/$MARKER_FILE_NAME\"" "\"$MARKER_FILE_NAME\""
  fi
  # Photos: recursive upload. The -wal/-shm SQLite companions are
  # deliberately excluded — the .backup copy above is the snapshot's
  # source of truth (see the header comment).
  if [ -d "$BACKUP_PHOTOS_DIR" ]; then
    printf 'put -r %s %s\n' "\"$BACKUP_PHOTOS_DIR\"" '"photos"'
  fi
} > "$UPLOAD_COMMANDS"

run_sftp_session "$UPLOAD_COMMANDS" "upload snapshot $SNAPSHOT_NAME" \
  || fail "snapshot upload failed; marker file NOT updated"
log "snapshot uploaded: $SNAPSHOT_REMOTE_PATH"

# ---------------------------------------------------------------------------
# Step 3: retention — keep the N most recent snapshots, delete older ones
# ---------------------------------------------------------------------------

LIST_COMMANDS="$STAGING_DIR/list-sftp.commands"
printf 'ls %s\n' "\"$BACKUP_REMOTE_DIR\"" > "$LIST_COMMANDS"

# List the remote directory (same stdin-feed technique as run_sftp_session:
# see its comment about sftp -b and BatchMode). The raw output also
# contains the echoed "sftp> ..." command lines; the snapshot-name
# pattern filter below discards everything that is not a snapshot.
LIST_OUTPUT="$(sshpass -e sftp "${SFTP_OPTIONS[@]}" "$BACKUP_SFTP_USER@$BACKUP_SFTP_HOST" \
  < "$LIST_COMMANDS" 2>/dev/null)"
list_status=$?
if [ "$list_status" -ne 0 ]; then
  log_error "remote listing failed (exit $list_status)"
  fail "remote listing failed; retention skipped, marker file NOT updated"
fi

# Extracts the snapshot directory names from the remote listing: only
# entries matching the snapshot-name pattern survive (stray files on
# the remote are ignored by retention).
snapshot_names() {
  # sftp's listing wraps into columns when stdout is not a tty and pads
  # entries with trailing spaces, so split every line into whitespace
  # tokens (one entry per line), take the basename of each token (the
  # listing prefixes entries with the directory path), then filter by
  # the anchored snapshot-name pattern.
  printf '%s\n' "$LIST_OUTPUT" \
    | awk '{ for (token_index = 1; token_index <= NF; token_index++) print $token_index }' \
    | awk -F/ '{ print $NF }' \
    | grep -E "$SNAPSHOT_NAME_PATTERN" || true
}

SNAPSHOT_COUNT="$(snapshot_names | grep -c '' || true)"

if [ "$SNAPSHOT_COUNT" -gt "$BACKUP_RETENTION_COUNT" ]; then
  # Obsolete snapshots: everything beyond the N newest, oldest first.
  # The timestamp naming makes this lexicographic order chronological.
  snapshot_names | sort | head -n "$((SNAPSHOT_COUNT - BACKUP_RETENTION_COUNT))" \
    > "$STAGING_DIR/obsolete-snapshots.txt"
  deleted_snapshot_count=0
  while read -r obsolete_snapshot; do
    [ -n "$obsolete_snapshot" ] || continue
    log "retention: deleting old snapshot $obsolete_snapshot"
    delete_remote_directory_tree "$BACKUP_REMOTE_DIR/$obsolete_snapshot" \
      || fail "retention cleanup failed for $obsolete_snapshot; marker file NOT updated"
    deleted_snapshot_count=$((deleted_snapshot_count + 1))
  done < "$STAGING_DIR/obsolete-snapshots.txt"
  log "retention applied: kept $BACKUP_RETENTION_COUNT newest snapshots, deleted $deleted_snapshot_count"
else
  log "retention: $SNAPSHOT_COUNT snapshots on the remote, limit $BACKUP_RETENTION_COUNT — nothing to delete"
fi

# ---------------------------------------------------------------------------
# Step 4: the marker file — written ONLY after everything above succeeded
# ---------------------------------------------------------------------------

MARKER_PATH="$BACKUP_DATA_DIR/$MARKER_FILE_NAME"
MARKER_TEMP_PATH="$BACKUP_DATA_DIR/.$MARKER_FILE_NAME.tmp"
date -u +"$MARKER_TIMESTAMP_FORMAT" > "$MARKER_TEMP_PATH" || fail "cannot write marker temp file: $MARKER_TEMP_PATH"
mv "$MARKER_TEMP_PATH" "$MARKER_PATH" || fail "cannot move marker into place: $MARKER_PATH"
log "backup succeeded: snapshot $SNAPSHOT_NAME, marker written to $MARKER_PATH"
exit 0