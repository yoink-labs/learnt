#!/usr/bin/env bash
# Build the iOS client (React Native for iOS, macos/ios) for the iOS Simulator.
#   scripts/build-ios.sh [Release|Debug]
# Release bundles the JS into the app (no Metro needed); Debug loads it from Metro (npm start in macos/).
# Install on a booted simulator: xcrun simctl install booted "<printed path>/learnt.app"
set -euo pipefail
CONFIG="${1:-Release}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MAC="$ROOT/macos"
export LANG="${LANG:-en_US.UTF-8}"
# Outside the repo by default (see build-mac.sh); override with LEARNT_IOS_DERIVED_DATA.
DERIVED="${LEARNT_IOS_DERIVED_DATA:-$HOME/Library/Developer/Xcode/DerivedData/learnt-ios}"

cd "$MAC"
[ -d node_modules ] || npm ci
if [ ! -d ios/Pods ]; then
  # Locked Ruby and gems (see Makefile ios-install): Podfile.lock checksums depend on them.
  RUBY_BIN="$(brew --prefix ruby@3.3 2>/dev/null)/bin"
  bundle_cmd() { PATH="$RUBY_BIN:$PATH" bundle "$@"; }
  bundle_cmd install
  (cd ios && bundle_cmd exec pod install --deployment)
fi

LOG="$DERIVED/xcodebuild-$CONFIG.log"
mkdir -p "$(dirname "$LOG")"
# Signed to run locally (no team): the Keychain needs the entitlements that signing adds, even on the simulator.
echo "Building learnt.app for the iOS Simulator ($CONFIG); log: $LOG"
if ! xcodebuild \
  -workspace ios/LearntiOS.xcworkspace \
  -scheme LearntiOS \
  -configuration "$CONFIG" \
  -sdk iphonesimulator \
  -destination "generic/platform=iOS Simulator" \
  -derivedDataPath "$DERIVED" \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= COMPILER_INDEX_STORE_ENABLE=NO \
  build >"$LOG" 2>&1; then
  grep -E "error:|\*\* BUILD" "$LOG" | tail -30
  exit 1
fi
APP="$DERIVED/Build/Products/$CONFIG-iphonesimulator/learnt.app"
test -x "$APP/learnt"
if [[ "$CONFIG" == Release ]]; then
  test -s "$APP/main.jsbundle"
fi
echo "Built $APP"
