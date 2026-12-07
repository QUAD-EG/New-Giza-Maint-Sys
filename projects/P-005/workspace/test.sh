#!/bin/sh
# Runs the test suite through npm test (see package.json). Stdlib node:test only.
set -eu
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[test] Node.js was not found on PATH. Install Node.js 22 (see .nvmrc) and run again." >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "[test] npm was not found on PATH. It is installed together with Node.js 22." >&2
  exit 1
fi

echo "[test] Node version: $(node --version)"
exec npm test
