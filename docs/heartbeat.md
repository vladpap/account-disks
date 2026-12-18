# External heartbeat monitor (ticket #65)

The production system must be noticed when it breaks, without a human
watching it (spec #21, story 12; decision #16). This monitor is that
notice: a cron job on the VPS runs `ops/heartbeat/heartbeat-check.sh`
every 5 minutes; the script checks the app container, the `/healthz`
liveness endpoint, and the disk, and — only when everything is healthy
— pings an external heartbeat service. When the pings STOP, the
service emails the admin's technical mailbox.

Related reading: `docs/deployment.md` (the VPS layout this monitor
watches), the `/healthz` contract (ticket #59,
`server/src/routes/healthz.ts`), decision #16 (issue #16), stories 12–15
of spec #21 (issue #21).

## How it works (dead-man semantics)

```
cron (every 5 min)
   └── heartbeat-check.sh
         1. container running and not restarting   ── fail ─┐
         2. GET /healthz == HTTP 200               ── fail ─┤
         3. disk usage < 90%                       ── fail ─┤
         4. ping the external heartbeat service    <────────┘ (only when 1–3 pass)
                                                       fail ──> log, exit 1
```

The external service is a dead man's switch: it expects a ping every
5 minutes and sends an email when the pings stop arriving. The script
therefore pings ONLY on a fully healthy run. Any failed check means no
ping, a logged reason, and a non-zero exit; the service alerts after
its grace period. The monitor never sends anything to the accounting
Telegram group — technical failures belong to the technical channel
only (story 15).

The checks run in order and stop at the first failure: when the
container is down, the container check already names the root cause
(the `/healthz` check would fail too, but for a less specific reason).

## What is checked

| # | Check | How | Pass condition |
|---|-------|-----|----------------|
| 1 | App container | `docker inspect` state of the compose app service (default name `account-disks-app-1`, see configuration) | `Running=true` and `Restarting=false` |
| 2 | `/healthz` through Caddy | `curl` GET of `HEARTBEAT_HEALTHZ_URL`, timeout `HEARTBEAT_HTTP_TIMEOUT_SECONDS` (default 10 s) | HTTP 200. The response body is captured for the log: on 503 it names the failed subsystem (`database: unreachable` or `sender: silent`, ticket #59 contract) |
| 3 | Disk usage | `df` of `HEARTBEAT_DISK_PATH` (default `/`, the filesystem holding the data bind mount) | usage strictly below `HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT` (default 90). Story 14: a disk that fills past the threshold is a failure signal even while the app still runs |
| 4 | Heartbeat ping | `curl` GET of `HEARTBEAT_PING_URL` (secret; never logged), same timeout | HTTP 2xx from the external service |

## Thresholds and timing

| Parameter | Value | Where |
|-----------|-------|-------|
| Cron cadence | every 5 minutes (`*/5 * * * *`) | crontab on the VPS (below) |
| Disk usage threshold | 90% (fails at or above) | `HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT` |
| HTTP timeout (/healthz and ping) | 10 s | `HEARTBEAT_HTTP_TIMEOUT_SECONDS` |
| External service grace time | 10 minutes (recommended) | the check's settings on the service (manual step) |

Detection time: a failure is visible in the local log on the next run
(≤ 5 minutes) and reaches the admin's mailbox after the service's grace
period expires — roughly 10–15 minutes after the last healthy ping.
The grace period rides out brief VPS reboots; 2–3 missed pings trigger
the alert. During planned maintenance, pause the check on the service
instead of letting it page.

## Service choice: healthchecks.io

The monitor needs a hosted dead-man's-ping service: simple HTTP GET
pings from cron, email alerts when pings stop, no infrastructure to
run. **healthchecks.io** is the choice:

- the push-ping model matches the design exactly: the script pings on
  success, the service alerts on silence (it is built for monitoring
  cron jobs);
- the free Hobbyist plan covers the need: up to 20 checks, and we need
  one (healthchecks.io/pricing); email is the service's baseline
  notification channel, SMS/voice are paid add-ons we do not need;
- the ping URL is a plain HTTPS GET — one `curl` line, no SDK;
- the service supports a grace time per check and pausing checks for
  maintenance.

Alternatives considered and rejected: UptimeRobot-style URL pollers
monitor a URL directly instead of the cron script's verdict, which
would split the checks across two systems; self-hosting the open-source
healthchecks server would put monitoring infrastructure on the very
VPS it monitors. (The spec explicitly leaves the service choice to
implementation, issue #21 "Out of Scope".)

## Technical channel vs. accounting group (story 15)

The alert email must go to a SEPARATE TECHNICAL mailbox of the admin,
never to the accounting group chat or its email. Business notifications
(the bot's postings) stay in the accounting group; technical failures
(container down, disk full, bot silent) go to the technical mailbox
only. The separation is configured in one place: the notification email
of the healthchecks.io check, set when the human creates the check
(manual step 2 below). The monitor script itself sends nothing to
Telegram — the separation holds by construction.

## Configuration

Every value comes from an environment variable or from a config file:
`HEARTBEAT_CONFIG_FILE` (default: `heartbeat.conf` next to the script).
Environment variables win over the config file; the file wins over the
script's built-in defaults. The config file is plain `KEY=value` lines
(never sourced, only whitelisted keys are read); see
`ops/heartbeat/heartbeat.conf.example` for the template. This differs
from backup.sh/restore-check.sh, which `source` their config files:
this script runs unattended from cron every 5 minutes, so its config
must never be able to execute code (the rationale is in the script
comment).

| Key | Default | Meaning |
|-----|---------|---------|
| `HEARTBEAT_PING_URL` | — (required) | ping URL of the external service. **Secret**: it is the key of the alert channel — whoever holds it can complete the dead-man's ping and hide a failure. Store it like the deployment `.env`: mode 600, never committed (`ops/heartbeat/.gitignore` keeps `heartbeat.conf` out of git) |
| `HEARTBEAT_HEALTHZ_URL` | — (required) | `/healthz` through Caddy. Production: `https://<APP_DOMAIN>/healthz`; local demo: `http://localhost:8080/healthz` |
| `HEARTBEAT_CONTAINER_NAME` | `account-disks-app-1` | compose project name `account-disks` (the `/opt/account-disks` directory) + service `app` + instance `1`; verify with `docker compose ps` |
| `HEARTBEAT_DISK_PATH` | `/` | filesystem to watch; the data bind mount lives on `/` in the production layout |
| `HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT` | `90` | disk usage threshold in percent |
| `HEARTBEAT_HTTP_TIMEOUT_SECONDS` | `10` | curl timeout for `/healthz` and the ping |

## Installation on the VPS (one time)

The script ships with the repository; the deployment directory is
`/opt/account-disks` (docs/deployment.md), so the script lands at
`/opt/account-disks/ops/heartbeat/heartbeat-check.sh`.

```sh
cd /opt/account-disks
chmod +x ops/heartbeat/heartbeat-check.sh        # keep the executable bit
cp ops/heartbeat/heartbeat.conf.example ops/heartbeat/heartbeat.conf
chmod 600 ops/heartbeat/heartbeat.conf
# edit ops/heartbeat/heartbeat.conf: HEARTBEAT_PING_URL and
# HEARTBEAT_HEALTHZ_URL (https://<APP_DOMAIN>/healthz)
```

Cron (the exact line — the redirect is the log destination):

```
*/5 * * * * /opt/account-disks/ops/heartbeat/heartbeat-check.sh >> /var/log/account-disks-heartbeat.log 2>&1
```

Install it with `crontab -e` (as the user that owns the deployment
directory). The script writes one timestamped line per check plus a
final result line; cron appends everything to
`/var/log/account-disks-heartbeat.log`. The file grows by a few
kilobytes per month; an optional logrotate entry keeps it bounded:

```
/var/log/account-disks-heartbeat.log {
    weekly
    rotate 8
    compress
    missingok
    notifempty
}
```

## Manual setup checklist (the human steps)

The script logic is proven locally (see "Local demo" below); the two
steps that need a real account and a real mailbox are manual, once:

1. **Create the check.** Sign up at healthchecks.io, create a check
   (Simple schedule): Period 5 minutes, Grace time 10 minutes. Copy
   its ping URL (`https://hc-ping.com/<uuid>`).
2. **Set the technical email.** In the check's notification settings,
   put the admin's SEPARATE TECHNICAL mailbox (not the accounting
   group, story 15), and confirm the mailbox receives the test
   notification.
3. **Store the ping URL on the VPS** in
   `/opt/account-disks/ops/heartbeat/heartbeat.conf` (mode 600), next
   to `HEARTBEAT_HEALTHZ_URL=https://<APP_DOMAIN>/healthz`.
4. **Install the cron line** above and run the script once by hand:
   expect exit 0, `[heartbeat]` log lines in the output, and a received
   ping on the healthchecks.io dashboard.
5. **Prove the alert path** (closes the ticket's demo criterion
   «потеря пинга приводит к письму»): stop the app container
   (`docker compose stop app`) or remove the cron line, wait past the
   grace period, and confirm the alert email arrives in the technical
   mailbox; then restore and confirm the pings resume. This step needs
   the real service and the real mailbox — it cannot be faked locally,
   and no email is simulated anywhere in this repository.

## Failure semantics: how the admin sees a failure

Two independent signals, by design:

1. **Email** — the external service emails the technical mailbox when
   pings stop (after the grace period). This works even when the VPS
   itself is dead, because the check runs on the service's side.
2. **Local log** — every run appends to
   `/var/log/account-disks-heartbeat.log`. A failed run looks like:

```
2026-12-18T06:30:00Z [heartbeat] container: container 'account-disks-app-1' is running and not restarting
2026-12-18T06:30:00Z [heartbeat] ERROR: healthz: GET https://disks.example.com/healthz returned HTTP 503 (expected 200); body: {"status":"unavailable","checks":{"database":"ok","sender":"silent"}}
2026-12-18T06:30:00Z [heartbeat] ERROR: result: check 'healthz' failed: NO heartbeat ping was sent; the external service will alert the admin after its grace period (local log: this file)
```

Exit codes: 0 healthy (ping sent), 1 a check or the ping failed, 2 a
configuration error. The 503 body in the log names WHY the system is
not alive (database unreachable or sender silent > 10 minutes — the
`/healthz` contract, ticket #59); the disk line reports the measured
percent against the threshold.

## Local demo (proving the script logic without the real service)

The demo stack (docs/deployment.md) plus a stand-in ping receiver
reproduce the monitor's behaviour on a workstation:

```sh
# 1. Demo stack (placeholder .env, see docs/deployment.md):
docker compose -f docker-compose.yml -f docker-compose.demo.yml up --build -d

# 2. Stand-in ping receiver (logs every GET; NOT an email sender):
python3 ops/heartbeat/local-ping-receiver.py 8090 &

# 3. Healthy run — the receiver logs one ping, exit 0:
HEARTBEAT_PING_URL=http://127.0.0.1:8090/demo-token \
HEARTBEAT_HEALTHZ_URL=http://localhost:8080/healthz \
HEARTBEAT_CONTAINER_NAME=<name from docker compose ps> \
ops/heartbeat/heartbeat-check.sh

# 4. App down — no ping, exit 1, the log names the container check:
docker compose -f docker-compose.yml -f docker-compose.demo.yml stop app
#    (run the command from step 3 again)
docker compose -f docker-compose.yml -f docker-compose.demo.yml start app

# 5. Disk threshold — make the threshold check fire honestly:
HEARTBEAT_DISK_USAGE_THRESHOLD_PERCENT=1 ...   # any real usage >= 1% fails
#    (and the pass direction: a threshold above the real usage passes)

# 6. /healthz failure path — point the URL at a stub that answers 503
#    with the contract body, or at a dead port (connection refused);
#    both fail with the reason in the log. The 503 BODY itself is the
#    /healthz contract, tested in the application's integration tests
#    (ticket #59) — the monitor only reads the status code and the body.
```

What the local demo proves: the ping goes out only on a healthy run
and stays silent on every failure, with the reason logged. What it
cannot prove (honestly): the real service's email delivery — that is
manual step 5 above.

## Files

| Path | Role |
|------|------|
| `ops/heartbeat/heartbeat-check.sh` | the check script run by cron |
| `ops/heartbeat/heartbeat.conf.example` | config template (placeholders only) |
| `ops/heartbeat/.gitignore` | keeps the real `heartbeat.conf` (secret) out of git |
| `ops/heartbeat/local-ping-receiver.py` | demo-only stand-in that logs pings; never used on the VPS |
| `docs/heartbeat.md` | this document |