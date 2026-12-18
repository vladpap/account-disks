#!/usr/bin/env python3
"""Local stand-in for the external heartbeat service (demo only).

The production monitor pings a hosted service (healthchecks.io, see
docs/heartbeat.md); no such service exists in a local demo. This tiny
HTTP server logs every GET request, so the demo can prove that the
check script pings when the system is healthy and stays silent when a
check fails.

It does NOT send email: the "missed ping -> email" step belongs to the
hosted service in production and is a manual setup step documented in
docs/heartbeat.md.

Usage:
    python3 local-ping-receiver.py [port]    # default port 8090

Point the monitor at it, for example:
    HEARTBEAT_PING_URL=http://127.0.0.1:8090/demo-ping-token

Every received ping prints one line: timestamp, method, path, client.
"""

import sys
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer

DEFAULT_PORT = 8090


class PingLoggingRequestHandler(BaseHTTPRequestHandler):
    """Answers 200 to every GET and logs the request, like a ping receiver."""

    def do_GET(self):
        """Log the ping as one line (timestamp, method, path, client), then
        answer 200 with body "ok" — the minimal response a dead-man's ping
        service is expected to accept."""
        timestamp = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
        print(
            f"{timestamp} {self.command} {self.path} from {self.client_address[0]}",
            flush=True,
        )
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(b"ok\n")

    def log_message(self, format_string, *args):
        """Silence the default per-request log; do_GET logs every ping itself."""


def main():
    """Start the receiver on the port given as the first argument."""
    port = int(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_PORT
    server = HTTPServer(("127.0.0.1", port), PingLoggingRequestHandler)
    print(
        f"local ping receiver listening on http://127.0.0.1:{port} (Ctrl-C to stop)",
        flush=True,
    )
    server.serve_forever()


if __name__ == "__main__":
    main()