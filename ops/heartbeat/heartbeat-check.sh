#!/usr/bin/env bash
#
# Heartbeat check for the account-disks production VPS (ticket #65,
# spec #21, decision #16).
#
# A cron job on the VPS runs this script every 5 minutes (the exact
# crontab line and the log destination are in docs/heartbeat.md). It
# performs three checks, in this order:
#
#   1. the app container is running and not restarting;
#   2. GET /healthz through Caddy answers HTTP 200 (the /healthz
#      contract is ticket #59: its 503 body names the failed
#      subsystem, and the body is captured here for the log);
#   3. the filesystem that holds the data is below the disk usage
#      threshold (story 14: a full disk IS a failure signal).
#
# ONLY when all three checks pass does the script ping the external
# heartbeat service — a dead-man's ping: the service emails the admin's
# technical mailbox when the ping STOPS arriving. When any check fails,
# the script does NOT ping, logs the reason, and exits non-zero; the
# service then alerts after its grace period.
#
# Configuration: every value can come from an environment variable or
# from a config file (HEARTBEAT_CONFIG_FILE, default: heartbeat.conf
# next to this script). Environment variables win over the config
# file; the config file wins over the built-in defaults below. The
# config file holds the ping URL, which is a SECRET (it is the key of
# the alert channel): store it like the deployment .env, mode 600, and
# never commit it (ops/heartbeat/.gitignore keeps it out of git).
#
# Exit codes:
#   0  all checks passed and the heartbeat ping was sent
#   1  a check failed (the reason is in the log) or the ping failed
#   2  configuration error (missing or invalid required value)

set -u
set -o pipefail

SCRIPT_DIRECTORY="$(cd "$(dirname "$0")" && pwd)"

# --- Named constants (no magic numbers below this line) ----------------

# Exit codes of this script.
readonly EXIT_CODE_HEALTHY=0
readonly EXIT_CODE_CHECK_FAILED=1
readonly EXIT_CODE_CONFIG_ERROR=2

# Default app container name. Docker compose names containers
# <project>-<service>-<index>; the production deployment directory is
# /opt/account-disks, so the compose project is "account-disks" and
# the app service produces "account-disks-app-1" (docs/deployment.md).
# Override with HEARTBEAT_CONTAINER_NAME when the project differs.
readonly DEFAULT_CONTAINER_NAME="account-disks-app-1"

# Filesystem to watch: the data bind mount lives on the root filesystem
# in the production layout, so "/" is the default. Point it at the data
# directory to watch whichever filesystem actually holds the data.
readonly DEFAULT_DISK_PATH="/"

# Disk usage threshold in percent (story 14: overflow above 90% is a
# failure signal). The check fails when usage REACHES the threshold.
readonly DEFAULT_DISK_USAGE_THRESHOLD_PERCENT=90

# Curl timeout in seconds for both HTTP requests (/healthz and the
# heartbeat ping): a hung request must not hold the cron slot open.
readonly DEFAULT_HTTP_TIMEOUT_SECONDS=10

# Response bodies are captured for the log but truncated to this many
# bytes, so one oversized answer cannot bloat the log file.
readonly MAX_CAPTURED_BODY_BYTES=500

# The config keys this script reads. Anything else in the config file
# is ignored, so a typo or a stray line can never define new variables.
readonly CONFIG_KEYS="
HEARTBEAT_PING_URL
HEARTBEAT_HEALTHZ_URL
HEARTBEAT_CONTAINER_NAME
HEARTBEAT_DISK_PATH
HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT
HEARTBEAT_HTTP_TIMEOUT_SECONDS
"

# --- Logging -------------------------------------------------------------

# Print one timestamped log line to stdout. Cron redirects stdout to
# the log file (docs/heartbeat.md); manual runs simply show it.
#
# @param level     "OK" or "FAIL" — the verdict of the line.
# @param check_name the check the line belongs to (container, healthz,
#                   disk, heartbeat, config, result).
# @param message   the human-readable detail.
log_line() {
    local level="$1"
    local check_name="$2"
    local message="$3"
    printf '%s %s %s: %s\n' \
        "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$level" "$check_name" "$message"
}

# --- Configuration -------------------------------------------------------

# Remove leading and trailing whitespace from a string.
#
# @param value the raw string (a config key or value).
# @returns the trimmed string on stdout.
trim_surrounding_spaces() {
    printf '%s' "$1" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//'
}

# Whether a config key is one this script reads (CONFIG_KEYS).
#
# @param candidate_key the key parsed from the config file.
# @returns 0 when the key is on the whitelist, 1 otherwise.
is_config_key_allowed() {
    local candidate_key="$1"
    local allowed_key
    for allowed_key in $CONFIG_KEYS; do
        if [ "$allowed_key" = "$candidate_key" ]; then
            return 0
        fi
    done
    return 1
}

# Load KEY=value lines from the config file into shell variables.
#
# The file is parsed line by line (never sourced), so it cannot run
# code: only whitelisted keys are accepted, whole lines starting with
# "#" are comments, and keys the environment already provides are left
# alone (environment variables win over the config file).
#
# @param config_file_path path to read; a missing file is not an error.
load_config_file() {
    local config_file_path="$1"
    [ -f "$config_file_path" ] || return 0
    local line key value
    while IFS= read -r line || [ -n "$line" ]; do
        case "$line" in
            ''|'#'*) continue ;;
        esac
        case "$line" in
            *=*) ;;
            *) continue ;;
        esac
        key="$(trim_surrounding_spaces "${line%%=*}")"
        value="$(trim_surrounding_spaces "${line#*=}")"
        is_config_key_allowed "$key" || continue
        # Environment variables win over the config file.
        [ -z "${!key:-}" ] || continue
        printf -v "$key" '%s' "$value"
    done < "$config_file_path"
}

# Whether a string is a positive integer (no sign, no decimal point).
#
# @param candidate the string to test.
# @returns 0 for 1, 2, 3, ...; 1 for anything else including 0.
is_positive_integer() {
    local candidate="$1"
    case "$candidate" in
        ''|*[!0-9]*) return 1 ;;
    esac
    [ "$candidate" -gt 0 ]
}

# Whether a string is an http:// or https:// URL.
#
# @param candidate the string to test.
# @returns 0 for http(s) URLs, 1 otherwise.
is_http_url() {
    case "$1" in
        http://*|https://*) return 0 ;;
        *) return 1 ;;
    esac
}

# Whether a command is available on this machine.
#
# @param command_name the program to look up (docker, curl, ...).
# @returns 0 when found, 1 otherwise.
require_command() {
    local command_name="$1"
    if ! command -v "$command_name" >/dev/null 2>&1; then
        log_line FAIL config "required command not found: $command_name"
        return 1
    fi
    return 0
}

# Validate the assembled configuration.
#
# @returns 0 when every required value is present and well formed,
#          1 otherwise (the reason is logged as a config FAIL line).
validate_configuration() {
    local missing_keys=""
    if [ -z "${HEARTBEAT_PING_URL:-}" ]; then
        missing_keys="$missing_keys HEARTBEAT_PING_URL"
    fi
    if [ -z "${HEARTBEAT_HEALTHZ_URL:-}" ]; then
        missing_keys="$missing_keys HEARTBEAT_HEALTHZ_URL"
    fi
    if [ -n "$missing_keys" ]; then
        log_line FAIL config "missing required value(s):$missing_keys (set them in the environment or in $HEARTBEAT_CONFIG_FILE; see ops/heartbeat/heartbeat.conf.example)"
        return 1
    fi
    if ! is_http_url "$HEARTBEAT_HEALTHZ_URL"; then
        log_line FAIL config "HEARTBEAT_HEALTHZ_URL must start with http:// or https:// (got: $HEARTBEAT_HEALTHZ_URL)"
        return 1
    fi
    if ! is_http_url "$HEARTBEAT_PING_URL"; then
        log_line FAIL config "HEARTBEAT_PING_URL must start with http:// or https:// (the value is not shown: it is a secret)"
        return 1
    fi
    if ! is_positive_integer "$HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT" \
        || [ "$HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT" -gt 100 ]; then
        log_line FAIL config "HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT must be an integer from 1 to 100 (got: $HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT)"
        return 1
    fi
    if ! is_positive_integer "$HEARTBEAT_HTTP_TIMEOUT_SECONDS"; then
        log_line FAIL config "HEARTBEAT_HTTP_TIMEOUT_SECONDS must be a positive integer (got: $HEARTBEAT_HTTP_TIMEOUT_SECONDS)"
        return 1
    fi
    if [ ! -d "$HEARTBEAT_DISK_PATH" ]; then
        log_line FAIL config "HEARTBEAT_DISK_PATH is not a directory: $HEARTBEAT_DISK_PATH"
        return 1
    fi
    require_command docker || return 1
    require_command curl || return 1
    return 0
}

# --- The three health checks ---------------------------------------------

# Check 1: the app container exists, is running, and is not restarting.
# A crash-looping container shows Running=false or Restarting=true and
# fails here (the /healthz check would catch what this one misses).
#
# @returns 0 when the container is running and stable, 1 otherwise.
check_container_is_running() {
    local container_state running restarting
    if ! container_state="$(docker inspect \
        --format '{{.State.Running}} {{.State.Restarting}}' \
        "$HEARTBEAT_CONTAINER_NAME" 2>/dev/null)"; then
        log_line FAIL container "docker inspect failed: container '$HEARTBEAT_CONTAINER_NAME' not found (or docker is unavailable)"
        return 1
    fi
    running="$(printf '%s' "$container_state" | awk '{print $1}')"
    restarting="$(printf '%s' "$container_state" | awk '{print $2}')"
    if [ "$running" = "true" ] && [ "$restarting" = "false" ]; then
        log_line OK container "container '$HEARTBEAT_CONTAINER_NAME' is running and not restarting"
        return 0
    fi
    if [ "$restarting" = "true" ]; then
        log_line FAIL container "container '$HEARTBEAT_CONTAINER_NAME' is restarting (crash loop?)"
    else
        log_line FAIL container "container '$HEARTBEAT_CONTAINER_NAME' is not running (docker state: $container_state)"
    fi
    return 1
}

# Check 2: GET /healthz through Caddy answers HTTP 200.
#
# Any other outcome fails: a non-200 status (the 503 body of ticket
# #59 names the failed subsystem — database unreachable or sender
# silent — and is captured here for the log) and a connection failure
# (Caddy down, wrong URL, timeout).
#
# @returns 0 on HTTP 200, 1 otherwise.
check_healthz_answers_ok() {
    local body_file http_code curl_exit_code body_excerpt
    body_file="$(mktemp "${TMPDIR:-/tmp}/heartbeat-healthz-body.XXXXXX")"
    http_code="$(curl --silent \
        --max-time "$HEARTBEAT_HTTP_TIMEOUT_SECONDS" \
        --output "$body_file" \
        --write-out '%{http_code}' \
        "$HEARTBEAT_HEALTHZ_URL")"
    curl_exit_code=$?
    if [ "$curl_exit_code" -ne 0 ]; then
        log_line FAIL healthz "request to $HEARTBEAT_HEALTHZ_URL failed (curl exit code $curl_exit_code: connection refused or timed out after ${HEARTBEAT_HTTP_TIMEOUT_SECONDS}s)"
        rm -f "$body_file"
        return 1
    fi
    body_excerpt="$(head -c "$MAX_CAPTURED_BODY_BYTES" "$body_file")"
    rm -f "$body_file"
    if [ "$http_code" != "200" ]; then
        log_line FAIL healthz "GET $HEARTBEAT_HEALTHZ_URL returned HTTP $http_code (expected 200); body: $body_excerpt"
        return 1
    fi
    log_line OK healthz "GET $HEARTBEAT_HEALTHZ_URL returned HTTP 200; body: $body_excerpt"
    return 0
}

# Check 3: the filesystem holding the data is below the disk usage
# threshold. Story 14: a disk that fills past the threshold is a
# failure signal in its own right, even while the app still runs.
#
# @returns 0 when usage is strictly below the threshold, 1 otherwise.
check_disk_usage_below_threshold() {
    local disk_usage_percent
    if ! disk_usage_percent="$(df -P "$HEARTBEAT_DISK_PATH" \
        | awk 'NR==2 {gsub(/%/, "", $5); print $5}')"; then
        log_line FAIL disk "df failed for path '$HEARTBEAT_DISK_PATH'"
        return 1
    fi
    case "$disk_usage_percent" in
        ''|*[!0-9]*)
            log_line FAIL disk "could not parse the df usage for '$HEARTBEAT_DISK_PATH' (got: '$disk_usage_percent')"
            return 1
            ;;
    esac
    if [ "$disk_usage_percent" -ge "$HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT" ]; then
        log_line FAIL disk "usage of '$HEARTBEAT_DISK_PATH' is ${disk_usage_percent}%, at or above the ${HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT}% threshold (story 14: a full disk is a failure signal)"
        return 1
    fi
    log_line OK disk "usage of '$HEARTBEAT_DISK_PATH' is ${disk_usage_percent}%, below the ${HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT}% threshold"
    return 0
}

# The dead-man's ping: sent ONLY when every check passed. The external
# service alerts (email to the admin's technical mailbox) when the ping
# stops arriving; a failure above deliberately skips the ping so the
# alert fires. The ping URL is a secret and is never logged.
#
# @returns 0 when the service accepted the ping (HTTP 2xx), 1 otherwise.
send_heartbeat_ping() {
    local http_code curl_exit_code
    http_code="$(curl --silent \
        --max-time "$HEARTBEAT_HTTP_TIMEOUT_SECONDS" \
        --output /dev/null \
        --write-out '%{http_code}' \
        "$HEARTBEAT_PING_URL")"
    curl_exit_code=$?
    if [ "$curl_exit_code" -ne 0 ]; then
        log_line FAIL heartbeat "the ping request to the heartbeat service failed (curl exit code $curl_exit_code: connection refused or timed out after ${HEARTBEAT_HTTP_TIMEOUT_SECONDS}s); the service will alert after its grace period"
        return 1
    fi
    case "$http_code" in
        2??)
            log_line OK heartbeat "the external heartbeat service accepted the ping (HTTP $http_code)"
            return 0
            ;;
        *)
            log_line FAIL heartbeat "the heartbeat service answered HTTP $http_code instead of 2xx; the ping may not have been recorded and the service will alert after its grace period"
            return 1
            ;;
    esac
}

# --- Main ----------------------------------------------------------------

# Log the summary line of a failed run: which check failed and what
# the consequence is (no ping, the service alerts after its grace).
#
# @param failed_check the name of the check that failed.
report_failed_check() {
    local failed_check="$1"
    log_line FAIL result "check '$failed_check' failed: NO heartbeat ping was sent; the external service will alert the admin after its grace period (local log: this file)"
}

# Run the three checks in order and ping only when all pass.
#
# @returns EXIT_CODE_HEALTHY when healthy and pinged,
#          EXIT_CODE_CHECK_FAILED when a check or the ping failed,
#          EXIT_CODE_CONFIG_ERROR when the configuration is unusable.
main() {
    if ! validate_configuration; then
        return "$EXIT_CODE_CONFIG_ERROR"
    fi

    if ! check_container_is_running; then
        report_failed_check container
        return "$EXIT_CODE_CHECK_FAILED"
    fi

    if ! check_healthz_answers_ok; then
        report_failed_check healthz
        return "$EXIT_CODE_CHECK_FAILED"
    fi

    if ! check_disk_usage_below_threshold; then
        report_failed_check disk
        return "$EXIT_CODE_CHECK_FAILED"
    fi

    # Every check passed: this is the only path that pings.
    if ! send_heartbeat_ping; then
        report_failed_check "heartbeat ping"
        return "$EXIT_CODE_CHECK_FAILED"
    fi

    log_line OK result "healthy: container running, /healthz answered 200, disk below ${HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT}%, heartbeat ping sent"
    return "$EXIT_CODE_HEALTHY"
}

HEARTBEAT_CONFIG_FILE="${HEARTBEAT_CONFIG_FILE:-$SCRIPT_DIRECTORY/heartbeat.conf}"
load_config_file "$HEARTBEAT_CONFIG_FILE"

HEARTBEAT_CONTAINER_NAME="${HEARTBEAT_CONTAINER_NAME:-$DEFAULT_CONTAINER_NAME}"
HEARTBEAT_DISK_PATH="${HEARTBEAT_DISK_PATH:-$DEFAULT_DISK_PATH}"
HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT="${HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT:-$DEFAULT_DISK_USAGE_THRESHOLD_PERCENT}"
HEARTBEAT_HTTP_TIMEOUT_SECONDS="${HEARTBEAT_HTTP_TIMEOUT_SECONDS:-$DEFAULT_HTTP_TIMEOUT_SECONDS}"

main
exit $?