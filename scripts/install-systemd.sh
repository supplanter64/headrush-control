#!/usr/bin/env bash
# Install, inspect, or remove the HeadRush Control systemd service on Raspberry Pi / Linux.
#
# Run with sudo for a boot-time system service (recommended for headless Raspberry Pi / mini PC):
#   sudo ./scripts/install-systemd.sh install
#   sudo ./scripts/install-systemd.sh hotspot-perms   # optional: passwordless nmcli for offline AP fallback
#   sudo ./scripts/install-systemd.sh status
#   sudo ./scripts/install-systemd.sh logs
#   sudo ./scripts/install-systemd.sh restart
#   sudo ./scripts/install-systemd.sh uninstall
#
# Or run without sudo for a per-user systemd service (~/.config/systemd/user/):
#   ./scripts/install-systemd.sh install
#
# Optional env vars respected at install time:
#   PORT (default 8787), BIND (default 0.0.0.0), HR_HOST, NODE_BIN,
#   HOTSPOT_PERMS=1 (with sudo: also install /etc/sudoers.d/headrush-nmcli for standalone Wi-Fi AP).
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
SUDOERS_FILE="/etc/sudoers.d/headrush-nmcli"
POWER_SUDOERS_FILE="/etc/sudoers.d/headrush-power"

install_power_perms() {
  if [[ "${EUID}" -ne 0 ]]; then
    echo "error: configuring passwordless reboot/poweroff requires sudo: sudo $0 power-perms" >&2
    exit 1
  fi
  local systemctl_path
  systemctl_path="$(command -v systemctl 2>/dev/null || true)"
  if [[ -z "${systemctl_path}" ]]; then
    echo "warning: systemctl not found in PATH; skipping ${POWER_SUDOERS_FILE}." >&2
    return 0
  fi
  if [[ "${RUN_USER}" == "root" ]]; then
    echo "Service runs as root; no sudoers entry needed for ${systemctl_path}."
    return 0
  fi
  local tmp
  tmp="$(mktemp)"
  printf '# Allow HeadRush Control UI to safely restart or power off this Linux host without a password\n%s ALL=(root) NOPASSWD: %s poweroff, %s reboot\n' "${RUN_USER}" "${systemctl_path}" "${systemctl_path}" > "${tmp}"
  chmod 0440 "${tmp}"
  if command -v visudo >/dev/null 2>&1; then
    if ! visudo -cf "${tmp}" >/dev/null; then
      rm -f "${tmp}"
      echo "error: visudo validation failed; ${POWER_SUDOERS_FILE} was not modified." >&2
      exit 1
    fi
  fi
  mkdir -p /etc/sudoers.d
  mv "${tmp}" "${POWER_SUDOERS_FILE}"
  chown root:root "${POWER_SUDOERS_FILE}"
  echo "Configured passwordless reboot/poweroff for ${RUN_USER} at ${POWER_SUDOERS_FILE} (${systemctl_path})."
}

install_hotspot_perms() {
  if [[ "${EUID}" -ne 0 ]]; then
    echo "error: configuring passwordless nmcli requires sudo: sudo $0 hotspot-perms" >&2
    exit 1
  fi
  local nmcli_path
  nmcli_path="$(command -v nmcli 2>/dev/null || true)"
  if [[ -z "${nmcli_path}" ]]; then
    echo "warning: nmcli (NetworkManager) not found in PATH; skipping ${SUDOERS_FILE}." >&2
    return 0
  fi
  if [[ "${RUN_USER}" == "root" ]]; then
    echo "Service runs as root; no sudoers entry needed for ${nmcli_path}."
    return 0
  fi
  local tmp
  tmp="$(mktemp)"
  printf '# Allow HeadRush Control standalone Wi-Fi AP fallback to manage NetworkManager without a password\n%s ALL=(root) NOPASSWD: %s\n' "${RUN_USER}" "${nmcli_path}" > "${tmp}"
  chmod 0440 "${tmp}"
  if command -v visudo >/dev/null 2>&1; then
    if ! visudo -cf "${tmp}" >/dev/null; then
      rm -f "${tmp}"
      echo "error: visudo validation failed; ${SUDOERS_FILE} was not modified." >&2
      exit 1
    fi
  fi
  mkdir -p /etc/sudoers.d
  mv "${tmp}" "${SUDOERS_FILE}"
  chown root:root "${SUDOERS_FILE}"
  echo "Configured passwordless nmcli for ${RUN_USER} at ${SUDOERS_FILE} (${nmcli_path})."
}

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

  if [[ "${HOTSPOT_PERMS:-0}" == "1" ]]; then
    install_hotspot_perms
  elif [[ "${MODE}" == "system" && "${RUN_USER}" != "root" ]] && command -v nmcli >/dev/null 2>&1 && [[ ! -f "${SUDOERS_FILE}" ]]; then
    echo "  Tip:  Run 'sudo $0 hotspot-perms' (or reinstall with HOTSPOT_PERMS=1) to allow standalone Wi-Fi AP fallback."
  fi
  if [[ "${POWER_PERMS:-0}" == "1" ]]; then
    install_power_perms
  elif [[ "${MODE}" == "system" && "${RUN_USER}" != "root" && ! -f "${POWER_SUDOERS_FILE}" ]]; then
    echo "  Tip:  Run 'sudo $0 power-perms' (or reinstall with POWER_PERMS=1) to allow safe UI Restart/Power Off Host."
  fi
}

uninstall_service() {
  "${SYSTEMCTL[@]}" disable --now "${SERVICE}.service" 2>/dev/null || true
  rm -f "${UNIT_FILE}"
  if [[ "${EUID}" -eq 0 && -f "${SUDOERS_FILE}" ]]; then
    rm -f "${SUDOERS_FILE}"
    echo "Removed ${SUDOERS_FILE}."
  fi
  if [[ "${EUID}" -eq 0 && -f "${POWER_SUDOERS_FILE}" ]]; then
    rm -f "${POWER_SUDOERS_FILE}"
    echo "Removed ${POWER_SUDOERS_FILE}."
  fi
  "${SYSTEMCTL[@]}" daemon-reload
  echo "Uninstalled ${SERVICE}.service (${MODE} mode)."
}

case "${cmd}" in
  install)
    install_service
    ;;
  hotspot-perms)
    install_hotspot_perms
    ;;
  power-perms)
    install_power_perms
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
    echo "usage: $0 [install|hotspot-perms|power-perms|uninstall|restart|status|logs]" >&2
    exit 2
    ;;
esac
