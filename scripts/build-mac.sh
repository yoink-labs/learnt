#!/usr/bin/env bash
# Build the native Mac client (React Native for macOS).
#   scripts/build-mac.sh [Release|Debug] [xcodebuild settings...]
# Release bundles the JS into the app (no Metro needed); Debug loads it from Metro (npm start in macos/).
set -euo pipefail
CONFIG="${1:-Release}"
if (( $# > 0 )); then
  shift
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MAC="$ROOT/macos"
export LANG="${LANG:-en_US.UTF-8}"
# Outside the repo: a checkout under a File Provider folder (iCloud Desktop & Documents) tags build
# products with extended attributes that codesign refuses.
DERIVED="${LEARNT_MAC_DERIVED_DATA:-$HOME/Library/Developer/Xcode/DerivedData/learnt-macos}"

cd "$MAC"
[ -f node_modules/react-native-macos/scripts/react_native_pods.rb ] || npm ci
if [ ! -f macos/Pods/Manifest.lock ]; then
  # Locked Ruby and gems (see Makefile mac-install): Podfile.lock checksums depend on them.
  RUBY_BIN="$(brew --prefix ruby@3.3 2>/dev/null)/bin"
  bundle_cmd() { PATH="$RUBY_BIN:$PATH" bundle "$@"; }
  bundle_cmd install
  (cd macos && bundle_cmd exec pod install --deployment)
fi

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
  "$@" \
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
