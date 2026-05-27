#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PRODUCT_NAME="$(node -e "console.log(require('./src-tauri/tauri.conf.json').productName)")"
VERSION="$(node -e "console.log(require('./src-tauri/tauri.conf.json').version)")"

case "$(uname -m)" in
  arm64)
    DMG_ARCH="aarch64"
    ;;
  x86_64)
    DMG_ARCH="x64"
    ;;
  *)
    DMG_ARCH="$(uname -m)"
    ;;
esac

BUNDLE_DIR="$ROOT_DIR/src-tauri/target/release/bundle"
MACOS_DIR="$BUNDLE_DIR/macos"
DMG_DIR="$BUNDLE_DIR/dmg"
DMG_SCRIPT="$DMG_DIR/bundle_dmg.sh"
DMG_PATH="$DMG_DIR/${PRODUCT_NAME}_${VERSION}_${DMG_ARCH}.dmg"

clean_transient_dmg_files() {
  find "$BUNDLE_DIR" -type f -name 'rw.*.dmg' -delete 2>/dev/null || true
}

clean_transient_dmg_files

set +e
npm run tauri -- build --bundles dmg
TAURI_DMG_STATUS=$?
set -e

if [[ $TAURI_DMG_STATUS -eq 0 ]]; then
  clean_transient_dmg_files
  exit 0
fi

echo "Tauri DMG bundling failed; retrying without Finder AppleScript styling..."
clean_transient_dmg_files

if [[ ! -x "$DMG_SCRIPT" ]]; then
  echo "Cannot find generated DMG script: $DMG_SCRIPT" >&2
  exit "$TAURI_DMG_STATUS"
fi

rm -f "$DMG_PATH"

bash "$DMG_SCRIPT" \
  --skip-jenkins \
  --volname "$PRODUCT_NAME" \
  --icon "${PRODUCT_NAME}.app" 180 170 \
  --app-drop-link 480 170 \
  "$DMG_PATH" \
  "$MACOS_DIR"

clean_transient_dmg_files
echo "DMG generated at: $DMG_PATH"
