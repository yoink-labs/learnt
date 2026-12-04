#!/usr/bin/env bash
# Build an architecture-specific Mac distribution ZIP from locked build inputs.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

ARCH="$(uname -m)"
NODE_VERSION=26.14.0
[[ "$(uname -s)" == Darwin ]] || { echo "Build the Mac package on macOS." >&2; exit 1; }
case "$ARCH" in
  arm64) NODE_SHA=57b68150e469154b550b3c7cc37311c53daeeb8517641d601e40c53e4c8ce26a ;;
  x86_64) NODE_SHA=01aaf60d9c3b1c31f455775aa9d5412505b1de6298e50ce1d5d9adb3f2076b1a ;;
  *) echo "Unsupported Mac architecture: $ARCH" >&2; exit 1 ;;
esac
NODE_ARCH="${ARCH/x86_64/x64}"
[[ "$(node -p process.arch)" == "$NODE_ARCH" ]] || { echo "Use a $NODE_ARCH Node build toolchain." >&2; exit 1; }
NODE_DIST="node-v$NODE_VERSION-darwin-$NODE_ARCH"
OUT="${LEARNT_MAC_PACKAGE_DIR:-$ROOT/dist/mac}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
export LEARNT_MAC_DERIVED_DATA="${LEARNT_MAC_DERIVED_DATA:-$OUT/.derived}"
STAGING="$(mktemp -d "$OUT/.package.XXXXXX")"
trap 'rm -rf "$STAGING"' EXIT

ARCHIVE="$OUT/$NODE_DIST.tar.xz"
verify_runtime() {
  printf '%s  %s\n' "$NODE_SHA" "$1" | shasum -a 256 --check --status
}
if ! [[ -f "$ARCHIVE" ]] || ! verify_runtime "$ARCHIVE"; then
  curl --fail --location --retry 3 "https://nodejs.org/dist/v$NODE_VERSION/$NODE_DIST.tar.xz" -o "$STAGING/node.tar.xz"
  verify_runtime "$STAGING/node.tar.xz"
  mv "$STAGING/node.tar.xz" "$ARCHIVE"
fi
tar -xf "$ARCHIVE" -C "$STAGING" "$NODE_DIST/bin/node" "$NODE_DIST/LICENSE"

npm run build -w host
npm run build -w web

# Install lockfile-pinned production dependencies away from the dev checkout. sharp
# needs the matching native module and libvips. The host bundle loads the DAEX SDK optionally.
DEPS="$STAGING/dependencies"
mkdir -p "$DEPS"
cp package.json package-lock.json "$DEPS/"
for workspace in shared bridge host web relay; do
  mkdir "$DEPS/$workspace"
  cp "$workspace/package.json" "$DEPS/$workspace/"
done
(cd "$DEPS" && npm ci --omit=dev --workspace host --workspace bridge --workspace shared --no-audit --no-fund)
rm -rf "$DEPS/node_modules/.bin" "$DEPS/node_modules/@learnt"

env -u SKIP_BUNDLING scripts/build-mac.sh Release ARCHS="$ARCH" ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO
APP="$STAGING/learnt.app"
ditto --norsrc --noextattr "$LEARNT_MAC_DERIVED_DATA/Build/Products/Release/learnt.app" "$APP"
RESOURCES="$APP/Contents/Resources"
HELPERS="$APP/Contents/Helpers"
mkdir -p "$HELPERS"
cp "$STAGING/$NODE_DIST/bin/node" "$HELPERS/"
cp "$STAGING/$NODE_DIST/LICENSE" "$RESOURCES/Node-LICENSE.txt"
cp host/dist/learnt.mjs host/dist/codeWorker.mjs "$RESOURCES/"
# Give Node a package scope inside the app, even when the app sits inside a checkout.
printf '%s\n' '{"name":"learnt-packaged-host","private":true,"type":"module"}' > "$RESOURCES/package.json"
ditto web/dist "$RESOURCES/web"
ditto "$DEPS/node_modules" "$RESOURCES/node_modules"
RELEASE="$({
  git rev-parse HEAD
  shasum -a 256 < "$RESOURCES/learnt.mjs"
  shasum -a 256 < "$RESOURCES/codeWorker.mjs"
  printf '%s\n' "$NODE_VERSION"
} | shasum -a 256 | cut -d ' ' -f 1)"
/usr/libexec/PlistBuddy -c "Add :LearntPackageRelease string $RELEASE" "$APP/Contents/Info.plist"

# The standalone app owns its local host and library. Sign only after staging,
# so Finder metadata from the Xcode output cannot invalidate the final seal.
IDENTITY="${LEARNT_MAC_SIGN_IDENTITY:--}"
SIGN=(--force --sign "$IDENTITY")
if [[ "$IDENTITY" != "-" ]]; then
  SIGN+=(--options runtime --timestamp)
fi
while IFS= read -r -d '' binary; do
  codesign "${SIGN[@]}" "$binary"
done < <(find "$RESOURCES/node_modules" -type f \( -name '*.node' -o -name '*.dylib' \) -print0)
codesign "${SIGN[@]}" --entitlements "$ROOT/macos/macos/Node.entitlements" "$HELPERS/node"
# Xcode ad-hoc signs any embedded frameworks. Replace those signatures for Developer ID.
if [[ -d "$APP/Contents/Frameworks" ]]; then
  while IFS= read -r -d '' binary; do
    codesign "${SIGN[@]}" "$binary"
  done < <(find "$APP/Contents/Frameworks" -depth \( -name '*.framework' -o -name '*.dylib' \) -print0)
fi
codesign "${SIGN[@]}" "$APP"
codesign --verify --deep --strict "$APP"

ZIP="learnt-macos-$NODE_ARCH.zip"
ditto -c -k --keepParent "$APP" "$STAGING/$ZIP"
mv -f "$STAGING/$ZIP" "$OUT/$ZIP"
printf 'Built %s\n' "$OUT/$ZIP"
