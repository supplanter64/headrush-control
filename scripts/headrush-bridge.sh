#!/usr/bin/env bash
# Launcher for HeadRush Control bridge server (works both interactively and under launchd).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

# Ensure Homebrew, standard macOS, and nvm Node binaries are discoverable under launchd.
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"
if ! command -v node >/dev/null 2>&1; then
  NVM_NODE="$(ls -d "${HOME}/.nvm/versions/node/"*/bin 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "${NVM_NODE}" ]]; then
    export PATH="${NVM_NODE}:${PATH}"
  fi
fi

NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" ]]; then
  echo "error: Node.js 22+ not found in PATH (${PATH})" >&2
  exit 1
fi

cd "${REPO_DIR}"
exec "${NODE_BIN}" "${REPO_DIR}/client/server.mjs"
