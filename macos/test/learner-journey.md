# iPhone learner journey

Run from a DAEX worktree on a Mac with Node 26, Xcode, an iOS simulator runtime, and the project's locked CocoaPods toolchain. Use a lane-created iPhone dedicated to testing. The runner installs learnt and replaces the app's pairing on that simulator.

~~~sh
npm ci
npm run build -w host
export LEARNT_IOS_DERIVED_DATA="$PWD/.daex/ios-derived"
scripts/build-ios.sh Release
"$DAEX_CLI_PATH" apple start --text
node scripts/native-learner-journey.mjs \
  --app "$LEARNT_IOS_DERIVED_DATA/Build/Products/Release-iphonesimulator/learnt.app"
~~~

If Xcode reports Finder metadata during signing, build with the default DerivedData location from [build-ios.sh](../../scripts/build-ios.sh), or pass an existing signed Release simulator app with `--app`.

For another run with the same app build, repeat the last command. Add `--proof` to file a screenshot of the reopened result and a video of reopening the lesson after restart in the DAEX proof drawer.

The runner opens the host-generated pairing link in the app. It seeds two empty lessons through an authenticated test peer. Through the iPhone UI it opens Fractions practice from the lesson list, sends a question, and submits 12 on the first fractions exercise. It checks the learner message, tutor bubble, and visible grade and skill progress. It returns to Home, restarts the app and real demo host on the same isolated library, checks that Pendulum notes is empty, and reopens Fractions practice from the list without pairing again. The read-only checks against the restarted host count the saved messages and attempts.

The host listens on loopback and writes to a new directory under the worktree's ignored `.daex/` directory. The runner stops the app and host and removes the fixture library. A failed run reports the stage and exits nonzero.

## Mac checks

Run `npm ci`, `npm ci --prefix macos`, `npm run build -w host`, and `npm run test:home --prefix macos` from the repository root. CI reuses its existing host build for this check. The journey renders the Mac app against an isolated Demo host. It covers starting from an empty library, retrying after a lost reply and a restart, draft and retry isolation across windows and libraries, Settings navigation, Continue and due work, and an explicit lesson launch. The runner shuts down its hosts and removes its fixture libraries.

The Mac app signs in through its launcher. The existing package smoke test in [scripts/smoke-mac-package.mjs](../../scripts/smoke-mac-package.mjs) exercises the packaged host and native sign-in over HTTP. The Swift test in [main.swift](main.swift) exercises one-time launch file consumption. Use the Mac package and launch-file steps in [CI](../../.github/workflows/ci.yml) to rerun those checks. Native Mac window interaction remains unverified.
