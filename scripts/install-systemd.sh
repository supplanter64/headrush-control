#!/usr/bin/env bash
# Install, inspect, or remove the HeadRush Control systemd service on Raspberry Pi / Linux.
#
# Run with sudo for a boot-time system service (recommended for headless Raspberry Pi / mini PC):
#   sudo ./scripts/install-systemd.sh install
#   sudo ./scripts/install-systemd.sh status
#   sudo ./scripts/install-systemd.sh logs
#   sudo ./scripts/install-systemd.sh restart
#   sudo ./scripts/install-systemd.sh uninstall
#
# Or run without sudo for a per-user systemd service (~/.config/systemd/user/):
#   ./scripts/install-systemd.sh install
#
# Optional env vars respected at install time: PORT (default 8787), BIND (default 0.0.0.0), HR_HOST, NODE_BIN.
set -euo pipefail

SERVICE="headrush-bridge"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SERVER_JS="${ROOT_DIR}/client/server.mjs"
cmd="${1:-status}"

if [[ "${EUID}" -eq 0 ]]; then
  MODE="system"
  RUN_USER="${SUDO_USER:-root}"
  RUN_GROUP="$(id -gn "${RUN_USER}")"
  UNIT_DIR="/etc/systemd/system"
  SYSTEMCTL=(systemctl)
  JOURNALCTL=(journalctl -u "${SERVICE}")
else
  MODE="user"
  RUN_USER="$(id -un)"
  RUN_GROUP="$(id -gn)"
  UNIT_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user"
  SYSTEMCTL=(systemctl --user)
  JOURNALCTL=(journalctl --user -u "${SERVICE}")
fi
UNIT_FILE="${UNIT_DIR}/${SERVICE}.service"

find_node() {
  if [[ -n "${NODE_BIN:-}" && -x "${NODE_BIN}" ]]; then
    echo "${NODE_BIN}"
    return
  fi
  if command -v node >/dev/null 2>&1; then
    command -v node
    return
  fi
  for cand in /usr/local/bin/node /usr/bin/node; do
    if [[ -x "${cand}" ]]; then
      echo "${cand}"
      return
    fi
  done
  echo "error: node (>=22) not found in PATH. Install Node.js 22+ or pass NODE_BIN=/path/to/node." >&2
  exit 1
}

install_service() {
  local node_path node_major
  node_path="$(find_node)"
  node_major="$("${node_path}" -p 'Number(process.versions.node.split(".")[0])')"
  if [[ "${node_major}" -lt 22 ]]; then
    echo "error: Node.js 22+ is required (found $("${node_path}" -v) at ${node_path})." >&2
    exit 1
  fi

  mkdir -p "${UNIT_DIR}"

  local user_lines="" wanted_by="default.target" after_units="network-online.target"
  if [[ "${MODE}" == "system" ]]; then
    user_lines="User=${RUN_USER}"$'\n'"Group=${RUN_GROUP}"$'\n'
    wanted_by="multi-user.target"
    after_units="network-online.target avahi-daemon.service"
  fi

  local hr_host_line=""
  if [[ -n "${HR_HOST:-}" ]]; then
    hr_host_line="Environment=HR_HOST=${HR_HOST}"$'\n'
  fi

  cat > "${UNIT_FILE}" <<EOF
[Unit]
Description=HeadRush Control LAN Bridge
After=${after_units}
Wants=network-online.target

[Service]
Type=simple
${user_lines}WorkingDirectory=${ROOT_DIR}
Environment=PORT=${PORT:-8787}
Environment=BIND=${BIND:-0.0.0.0}
${hr_host_line}ExecStart=${node_path} ${SERVER_JS}
Restart=always
RestartSec=3

[Install]
WantedBy=${wanted_by}
EOF

  "${SYSTEMCTL[@]}" daemon-reload
  "${SYSTEMCTL[@]}" enable --now "${SERVICE}.service"

  if [[ "${MODE}" == "user" ]] && command -v loginctl >/dev/null 2>&1; then
    loginctl enable-linger "${RUN_USER}" 2>/dev/null || true
  fi

  local lan_ip
  lan_ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  echo "Installed and started ${SERVICE}.service (${MODE} mode, user ${RUN_USER})."
  echo "  Unit: ${UNIT_FILE}"
  echo "  Node: ${node_path} ($("${node_path}" -v))"
  echo "  URL:  http://localhost:${PORT:-8787}"
  if [[ -n "${lan_ip}" ]]; then
    echo "  LAN:  http://${lan_ip}:${PORT:-8787}  (Perform: http://${lan_ip}:${PORT:-8787}/perform)"
  fi
}

uninstall_service() {
  "${SYSTEMCTL[@]}" disable --now "${SERVICE}.service" 2>/dev/null || true
  rm -f "${UNIT_FILE}"
  "${SYSTEMCTL[@]}" daemon-reload
  echo "Uninstalled ${SERVICE}.service (${MODE} mode)."
}

case "${cmd}" in
  install)
    install_service
    ;;
  uninstall)
    uninstall_service
    ;;
  restart)
    "${SYSTEMCTL[@]}" restart "${SERVICE}.service"
    echo "Restarted ${SERVICE}.service (${MODE} mode)."
    ;;
  status)
    "${SYSTEMCTL[@]}" status "${SERVICE}.service" --no-pager || true
    ;;
  logs)
    "${JOURNALCTL[@]}" -n 60 -f
    ;;
  *)
    echo "usage: $0 [install|uninstall|restart|status|logs]" >&2
    exit 2
    ;;
esac
