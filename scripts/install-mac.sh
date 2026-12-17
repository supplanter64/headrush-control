#!/usr/bin/env bash
set -euo pipefail

# Build the HeadRush Control standalone macOS app for the current architecture
# and deploy it to ~/Applications/HeadRush Control.app (never /Applications).
#
# Usage:
#   ./scripts/install-mac.sh [--no-launch] [--keep-system]

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DESKTOP_DIR="${REPO_ROOT}/desktop"
APP_NAME="HeadRush Control.app"
DEST_DIR="${HOME}/Applications"
DEST_APP="${DEST_DIR}/${APP_NAME}"
LEGACY_APP="/Applications/${APP_NAME}"

NO_LAUNCH=0
KEEP_SYSTEM=0
for arg in "$@"; do
  case "$arg" in
    --no-launch) NO_LAUNCH=1 ;;
    --keep-system) KEEP_SYSTEM=1 ;;
    -h|--help)
      sed -n '4,8p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

ARCH="$(uname -m)"
if [[ "$ARCH" == "arm64" ]]; then
  ARCH_FLAG="--arm64"
  BUILD_OUT="${DESKTOP_DIR}/dist/mac-arm64/${APP_NAME}"
else
  ARCH_FLAG="--x64"
  BUILD_OUT="${DESKTOP_DIR}/dist/mac/${APP_NAME}"
fi

echo "==> Staging HeadRush Control desktop assets..."
npm --prefix "$DESKTOP_DIR" run stage

if [[ ! -d "${DESKTOP_DIR}/node_modules/electron-builder" ]]; then
  echo "==> Installing desktop dependencies..."
  npm --prefix "$DESKTOP_DIR" install
fi

echo "==> Building ${APP_NAME} (${ARCH})..."
(cd "$DESKTOP_DIR" && CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --dir "$ARCH_FLAG")

if [[ ! -d "$BUILD_OUT" ]]; then
  echo "Expected built app not found at: ${BUILD_OUT}" >&2
  exit 1
fi

echo "==> Stopping any running HeadRush Control..."
osascript -e 'tell application "HeadRush Control" to quit' >/dev/null 2>&1 || true
sleep 1
pkill -f "HeadRush Control.app/Contents/MacOS/HeadRush Control" >/dev/null 2>&1 || true

mkdir -p "$DEST_DIR"
echo "==> Installing to ${DEST_APP}..."
rm -rf "$DEST_APP"
cp -R "$BUILD_OUT" "$DEST_APP"
xattr -dr com.apple.quarantine "$DEST_APP" >/dev/null 2>&1 || true
touch "$DEST_APP"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$DEST_APP" >/dev/null 2>&1 || true

if [[ "$KEEP_SYSTEM" -eq 0 && -d "$LEGACY_APP" ]]; then
  if rm -rf "$LEGACY_APP" 2>/dev/null; then
    echo "==> Removed legacy ${LEGACY_APP}"
  else
    echo "==> Note: could not remove legacy ${LEGACY_APP} (check permissions)"
  fi
fi

VERSION="$(node -p "require('${DESKTOP_DIR}/package.json').version")"
echo "==> Installed HeadRush Control v${VERSION} -> ${DEST_APP}"

if [[ "$NO_LAUNCH" -eq 0 ]]; then
  open "$DEST_APP"
fi
