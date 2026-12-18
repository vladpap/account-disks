#!/usr/bin/env bash
#
# Prune old image versions of the account-disks app package in GHCR
# (ticket #61; decision #13: GHCR keeps the 5 most recent image tags).
#
# Model: every push to main builds one image version tagged
# sha-<short-sha> plus the moving latest tag (docker/build-push-action
# pushes both tags as a single version). This script keeps the newest
# GHCR_KEEP versions (ordered by created_at) and deletes every older
# version; deleting a version removes all of its tags with it. Running
# it is idempotent: while the package holds at most GHCR_KEEP versions
# it deletes nothing, and a version that disappeared in the meantime
# (HTTP 404) is not an error.
#
# Consequence to remember: the rollback window is exactly this
# retention. A tag older than the newest GHCR_KEEP versions no longer
# exists in GHCR and cannot be redeployed without a fresh CI build.
#
# Where it runs: the build-and-push job of .github/workflows/ci.yml,
# right after the image push, using the built-in GITHUB_TOKEN (the job's
# packages: write permission covers version deletion). It can also run
# by hand for a one-off cleanup:
#
#   GITHUB_TOKEN=*** ./ghcr-retention.sh
#   DRY_RUN=1 ./ghcr-retention.sh     # print the plan, delete nothing
#
# Environment variables:
#   GHCR_TOKEN      token with packages:write (default: GITHUB_TOKEN)
#   GHCR_OWNER      package owner (default: vladpap)
#   GHCR_PACKAGE    package name (default: account-disks/app)
#   GHCR_KEEP       number of versions to keep (default: 5)
#   GHCR_API_BASE   API root (default: https://api.github.com)
#   DRY_RUN         "1" prints what would be deleted without deleting
#
# Exit codes: 0 on success (including "nothing to delete"); non-zero on
# a token, network, or unexpected-API error.

set -euo pipefail

# --- Configuration ---------------------------------------------------------

GHCR_TOKEN="${GHCR_TOKEN:-${GITHUB_TOKEN:-}}"
GHCR_OWNER="${GHCR_OWNER:-vladpap}"
GHCR_PACKAGE="${GHCR_PACKAGE:-account-disks/app}"
GHCR_KEEP="${GHCR_KEEP:-5}"
GHCR_API_BASE="${GHCR_API_BASE:-https://api.github.com}"
DRY_RUN="${DRY_RUN:-0}"
PAGE_SIZE=100

# Prints one log line to stdout.
# Arguments: the message.
log() {
  printf 'ghcr-retention: %s\n' "$*"
}

# Aborts the run with an error line on stderr and exit code 1.
# Arguments: the message describing what failed.
fail() {
  printf 'ghcr-retention: ERROR: %s\n' "$*" >&2
  exit 1
}

command -v curl >/dev/null 2>&1 || fail "curl is required"
command -v jq >/dev/null 2>&1 || fail "jq is required"
if [ -z "$GHCR_TOKEN" ]; then
  fail "no token: set GHCR_TOKEN or GITHUB_TOKEN"
fi
case "$GHCR_KEEP" in
  '' | *[!0-9]*)
    fail "GHCR_KEEP must be a positive integer, got '$GHCR_KEEP'"
    ;;
esac
if [ "$GHCR_KEEP" -lt 1 ]; then
  fail "GHCR_KEEP must be at least 1, got '$GHCR_KEEP'"
fi

# GHCR package names may contain slashes (this one is account-disks/app,
# matching the image path ghcr.io/vladpap/account-disks/app). A path
# parameter with a slash must be percent-encoded, or the API misroutes
# the request to a different package name.
GHCR_PACKAGE_ENCODED="${GHCR_PACKAGE//\//%2F}"
PACKAGE_PATH="/users/${GHCR_OWNER}/packages/container/${GHCR_PACKAGE_ENCODED}"

# --- API helpers -----------------------------------------------------------

# api_get PATH — GET the path with the token; print the response body on
# stdout. Fails the script on a network error, on 404 (the package does
# not exist — a wrong GHCR_OWNER/GHCR_PACKAGE is a configuration error),
# and on any other non-2xx status.
api_get() {
  local api_path="$1"
  local response status_code body
  response="$(curl -sS -w '\n%{http_code}' \
    -H "Authorization: Bearer ${GHCR_TOKEN}" \
    -H 'Accept: application/vnd.github+json' \
    "${GHCR_API_BASE}${api_path}")" || fail "GET ${api_path} failed (network error)"
  status_code="${response##*$'\n'}"
  body="${response%$'\n'*}"
  case "$status_code" in
    2??)
      printf '%s' "$body"
      ;;
    404)
      fail "package not found: ${GHCR_OWNER}/${GHCR_PACKAGE} (HTTP 404); check GHCR_OWNER and GHCR_PACKAGE"
      ;;
    *)
      fail "GET ${api_path} failed: HTTP ${status_code}: ${body}"
      ;;
  esac
}

# delete_version VERSION_ID — DELETE one version; prints the HTTP status
# code. Returns 0 for 204 (deleted) and 404 (already gone — deleting
# twice must not fail a run); returns 1 for any other status.
delete_version() {
  local version_id="$1"
  local response_file status_code
  response_file="$(mktemp)"
  status_code="$(curl -sS -o "$response_file" -w '%{http_code}' -X DELETE \
    -H "Authorization: Bearer ${GHCR_TOKEN}" \
    -H 'Accept: application/vnd.github+json' \
    "${GHCR_API_BASE}${PACKAGE_PATH}/versions/${version_id}")" || {
    rm -f "$response_file"
    fail "DELETE version ${version_id} failed (network error)"
  }
  rm -f "$response_file"
  case "$status_code" in
    204)
      return 0
      ;;
    404)
      log "version ${version_id} was already deleted (HTTP 404)"
      return 0
      ;;
    *)
      printf 'ghcr-retention: ERROR: deleting version %s failed: HTTP %s\n' \
        "$version_id" "$status_code" >&2
      return 1
      ;;
  esac
}

# list_versions_tsv — print one TSV line per package version:
# version id, created_at, comma-joined tags. Pages through the API
# until a short page ends the listing.
#
# Every fallible command substitution below is checked with an explicit
# if/then instead of relying on `set -e`: bash does NOT propagate errexit
# through command substitutions (a failing `x="$(f)"` inside a function
# that itself runs as `y="$(f)"` silently continues), and an unchecked
# failure here would turn the listing into an endless loop of empty
# pages. Returns 1 after api_get/fail already reported the error.
list_versions_tsv() {
  local page_number=1
  local page_json version_count
  while :; do
    if ! page_json="$(api_get "${PACKAGE_PATH}/versions?per_page=${PAGE_SIZE}&page=${page_number}")"; then
      return 1
    fi
    # A 2xx response that is not a list of versions means the API
    # contract broke; fail loudly instead of counting garbage.
    if ! version_count="$(printf '%s' "$page_json" \
      | jq 'if type == "array" then length else error("unexpected API response: not a list") end')"; then
      fail "unexpected API response on page ${page_number}: jq could not count versions"
    fi
    case "$version_count" in
      '' | *[!0-9]*)
        fail "unexpected API response on page ${page_number}: could not count versions"
        ;;
    esac
    if [ "$version_count" -eq 0 ]; then
      return 0
    fi
    printf '%s' "$page_json" \
      | jq -r '.[] | [ .id, .created_at, ((.metadata.container.tags // []) | join(",")) ] | @tsv'
    if [ "$version_count" -lt "$PAGE_SIZE" ]; then
      return 0
    fi
    page_number=$((page_number + 1))
  done
}

# --- Keep the newest GHCR_KEEP versions ------------------------------------

# Sort by created_at descending (the API timestamps are ISO 8601 UTC,
# so lexicographic order is chronological), with the version id as a
# deterministic tie-breaker. The first GHCR_KEEP lines are kept; every
# line after them is deleted.
if ! versions_tsv="$(list_versions_tsv)"; then
  exit 1
fi
versions_tsv="$(printf '%s\n' "$versions_tsv" | sort -t "$(printf '\t')" -k2,2r -k1,1nr)"

if [ -z "$versions_tsv" ]; then
  log "package ${GHCR_OWNER}/${GHCR_PACKAGE} has no versions; nothing to do"
  exit 0
fi

doomed_tsv="$(printf '%s\n' "$versions_tsv" | tail -n +$((GHCR_KEEP + 1)))"
if [ -z "$doomed_tsv" ]; then
  log "package holds at most ${GHCR_KEEP} versions; nothing to delete"
  exit 0
fi

log "keeping the ${GHCR_KEEP} newest versions of ${GHCR_OWNER}/${GHCR_PACKAGE}"

deleted_count=0
failed_count=0
while IFS="$(printf '\t')" read -r version_id created_at tags; do
  if [ -z "$version_id" ]; then
    continue
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "DRY RUN: would delete version ${version_id} (created ${created_at}, tags: ${tags:-none})"
    continue
  fi
  log "deleting version ${version_id} (created ${created_at}, tags: ${tags:-none})"
  if delete_version "$version_id"; then
    deleted_count=$((deleted_count + 1))
  else
    failed_count=$((failed_count + 1))
  fi
done <<< "$doomed_tsv"

if [ "$failed_count" -gt 0 ]; then
  fail "${failed_count} version deletion(s) failed; re-run to retry (the script is idempotent)"
fi

log "done: deleted ${deleted_count} old version(s), kept the ${GHCR_KEEP} newest"