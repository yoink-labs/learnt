#!/usr/bin/env bash
# Build the native Mac client (React Native for macOS).
#   scripts/build-mac.sh [Release|Debug]
# Release bundles the JS into the app (no Metro needed); Debug loads it from Metro (npm start in macos/).
set -euo pipefail
CONFIG="${1:-Release}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MAC="$ROOT/macos"
export LANG="${LANG:-en_US.UTF-8}"
# Outside the repo: a checkout under a File Provider folder (iCloud Desktop & Documents) tags build
# products with extended attributes that codesign refuses.
DERIVED="${LEARNT_MAC_DERIVED_DATA:-$HOME/Library/Developer/Xcode/DerivedData/learnt-macos}"

cd "$MAC"
[ -d node_modules ] || npm ci
[ -d macos/Pods ] || pod install --project-directory=macos

LOG="$DERIVED/xcodebuild-$CONFIG.log"
mkdir -p "$(dirname "$LOG")"
echo "Building learnt.app ($CONFIG); log: $LOG"
if ! xcodebuild \
  -workspace macos/LearntMac.xcworkspace \
  -scheme LearntMac-macOS \
  -configuration "$CONFIG" \
  -derivedDataPath "$DERIVED" \
  -destination "platform=macOS" \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= \
  build >"$LOG" 2>&1; then
  grep -E "error:|\*\* BUILD" "$LOG" | tail -30
  exit 1
fi
APP="$DERIVED/Build/Products/$CONFIG/learnt.app"
test -x "$APP/Contents/MacOS/learnt"
if [[ "$CONFIG" == Release ]]; then
  test -s "$APP/Contents/Resources/main.jsbundle"
fi
echo "Built $APP"
