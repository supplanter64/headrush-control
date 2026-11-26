#!/usr/bin/env bash
# Install, inspect, or remove the HeadRush Control macOS LaunchAgent.
# Usage:
#   ./scripts/install-launchagent.sh install    # start at login & keep alive
#   ./scripts/install-launchagent.sh uninstall  # stop & remove LaunchAgent
#   ./scripts/install-launchagent.sh restart    # restart running LaunchAgent
#   ./scripts/install-launchagent.sh status     # show launchctl status
#   ./scripts/install-launchagent.sh logs       # tail bridge log output
#
# Optional env vars respected at install time: PORT (default 8787), BIND (default 0.0.0.0), HR_HOST.
set -euo pipefail

LABEL="com.headrush.bridge"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LAUNCHER="${SCRIPT_DIR}/headrush-bridge.sh"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
LOG_FILE="${HOME}/Library/Logs/headrush-bridge.log"
UID_NUM="$(id -u)"

cmd="${1:-status}"

install_agent() {
  chmod +x "${LAUNCHER}"
  mkdir -p "${HOME}/Library/LaunchAgents" "${HOME}/Library/Logs"

  local env_entries=""
  env_entries+="    <key>PORT</key><string>${PORT:-8787}</string>"$'\n'
  env_entries+="    <key>BIND</key><string>${BIND:-0.0.0.0}</string>"$'\n'
  if [[ -n "${HR_HOST:-}" ]]; then
    env_entries+="    <key>HR_HOST</key><string>${HR_HOST}</string>"$'\n'
  fi

  cat > "${PLIST}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${LAUNCHER}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${env_entries}  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_FILE}</string>
  <key>StandardErrorPath</key>
  <string>${LOG_FILE}</string>
</dict>
</plist>
EOF

  launchctl bootout "gui/${UID_NUM}" "${PLIST}" 2>/dev/null || true
  launchctl bootstrap "gui/${UID_NUM}" "${PLIST}"
  echo "Installed and started ${LABEL}."
  echo "  Plist: ${PLIST}"
  echo "  Logs:  ${LOG_FILE}"
  echo "  URL:   http://localhost:${PORT:-8787}"
}

uninstall_agent() {
  launchctl bootout "gui/${UID_NUM}" "${PLIST}" 2>/dev/null || true
  rm -f "${PLIST}"
  echo "Uninstalled ${LABEL}."
}

case "${cmd}" in
  install)
    install_agent
    ;;
  uninstall)
    uninstall_agent
    ;;
  restart)
    launchctl kickstart -k "gui/${UID_NUM}/${LABEL}"
    echo "Restarted ${LABEL}."
    ;;
  status)
    if launchctl print "gui/${UID_NUM}/${LABEL}" >/dev/null 2>&1; then
      launchctl print "gui/${UID_NUM}/${LABEL}" | grep -E "state =|pid =|last exit code" || true
    else
      echo "${LABEL} is not loaded."
    fi
    ;;
  logs)
    tail -n 60 -f "${LOG_FILE}"
    ;;
  *)
    echo "usage: $0 [install|uninstall|restart|status|logs]" >&2
    exit 2
    ;;
esac
