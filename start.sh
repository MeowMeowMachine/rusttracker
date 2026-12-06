#!/usr/bin/env bash
# Start Player Tracker in the foreground (Linux/macOS). HOST=0.0.0.0 makes it reachable from the LAN.
cd "$(dirname "$0")"
exec node --no-warnings server.js
