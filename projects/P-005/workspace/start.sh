#!/bin/sh
# Starts the internal test server: node src/server.js (stdlib only, no PowerShell).
# Optional env vars: PORT (default 3000), HOST (default 127.0.0.1).
# This script does not read .env. Set variables in the shell before running it.
set -eu
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[start] Node.js was not found on PATH. Install Node.js 22 (see .nvmrc) and run again." >&2
  exit 1
fi

echo "[start] Node version: $(node --version)"
echo "[start] When 'Listening on' appears, open http://127.0.0.1:3000/ (or your PORT)."
echo "[start] Stop the server with Ctrl+C."
exec node src/server.js
