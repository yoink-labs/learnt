# learnt

A personal classroom with a persistent canvas and a tutor that builds on what you have shown you understand. A Mac hosts your library and model sessions, with a native window and a browser classroom.

The product spec is in [`spec/learnt-spec/PRD.md`](spec/learnt-spec/PRD.md), with design mockups in [`spec/learnt-spec/mockups`](spec/learnt-spec/mockups/index.html).

## Status

This is the pilot foundation:

- **S02 · Start the local classroom**: done. The launcher binds `127.0.0.1`, exchanges a short-lived bootstrap link for an HTTP-only session cookie, checks Host and Origin, and serves the UI and API from one origin.
- **S03 · Persist a lesson**: done. SQLite library with migrations, command receipts, sequenced events, snapshot, commands and the replaying event stream.
- **S01 · Connect a real tutor**: done. `--adapter daex` runs the tutor on this Mac's own provider sign-ins (Claude, Codex, …) through the DAEX SDK (`@daex-dev/sdk` 0.8.2, pinned), inside the host process: catalog, readiness, streamed replies, cancel, and typed recoverable errors. See [`bridge/src/adapters/daex/README.md`](bridge/src/adapters/daex/README.md). The deterministic **demo** adapter stays the default.
- **S05 · Leave and resume**: done. A fresh launch shows Home with "What are you curious about?", a Continue preview of the most recent lesson (title, last exchange, when, unsent draft) and the lesson list; an already-open tab keeps its view. Each browser's composer draft and transcript reading position are saved per lesson on the host (and the draft also in `localStorage`), restored on Continue after a closed tab or a host crash, and the tutor thread is reopened from the saved conversation.
- **S04 · Chat in the browser**: thin. Send, streamed preview replaced by the committed reply, Stop, and Retry with the same command ID all work against the demo adapter. Retrying an interrupted turn and real-provider turns come later.

## Quick start

Requirements: Node 26 (the current LTS). The host uses Node's built-in SQLite (`node:sqlite`).

```sh
make install      # npm workspaces
make dev          # dev: host + Vite with hot reload, demo tutor, library in ./.learnt-data
make run          # prod: build the UI and host bundle, then the host serves everything on :8765
```

On start, the host prints a one-time sign-in link and opens it in your browser. The link expires after two minutes and works once. After that the session cookie keeps you signed in, across host restarts too, for 30 days. To get a fresh link, restart the host.

Launcher options (pass through `ARGS`, for example `make run ARGS="--no-open"`):

| Flag | Default | |
|---|---|---|
| `--port` | `8765` (`LEARNT_PORT`) | Loopback port. The host binds a public interface only with `--lan`. |
| `--data-dir` | macOS `~/Library/Application Support/learnt`, Linux `~/.local/share/learnt` (`LEARNT_DATA_DIR`) | Library folder (`library.sqlite3`). `make dev` uses `./.learnt-data`. |
| `--adapter` | `demo` (`LEARNT_ADAPTER`) | `daex` uses the Mac's signed-in providers through the DAEX runtime (`daex` on `PATH`). Without one signed in, the tutor shows as unavailable. |
| `--backup <new-dir>` | off | Save a consistent copy of the library and referenced photos, then exit. |
| `--no-open` | off | Print the sign-in link without opening a browser. |
| `--dev` | off | Also accept the Vite origin `127.0.0.1:5173` and point the link there. |
| `--terminal-access` | off | Allow the host's OS account to sign in from the terminal. |
| `--terminal` | off | Join a running host's terminal classroom. Pass the same port and library folder as the host. |
| `--mac-app <app>` | none | Also open the native Mac client (a built `learnt.app`), signed in with its own single-use launch token in its environment. With `--no-open`, write the token to a private launch file and print `open -n <app> --args --launch-file <path>` instead. |
| `--lan` | off (`LEARNT_LAN=1`) | Also listen on this Mac's LAN addresses (binds `0.0.0.0`), for paired phones only. See [Pair a phone](#pair-a-phone). |
| `--print-pairing` | off (`LEARNT_PRINT_PAIRING=1`) | Issue a phone pairing code at startup and print it with the host fingerprint and `learnt://` link (development and simulator tests). |

`LEARNT_DEMO_DELAY_MS` sets the demo tutor's delay between chunks (default 45 ms). For `daex`: `LEARNT_DAEX_MODEL` picks the tutor model (default: the first signed-in provider's default, Claude first), `LEARNT_DAEX_RUNTIME` pins a runtime binary, `LEARNT_DAEX_HOME` moves the SDK state (default `<data dir>/daex`). `npm run probe:daex -w bridge` checks a real provider end to end.

## Study over SSH

Start your classroom with terminal access enabled. Then SSH into the Mac as the
same OS user who runs the host. From the checkout on that Mac, run:

```sh
# Start the host once, on the Mac
make run ARGS="--terminal-access"

# From an SSH shell on the Mac, join that host
node host/dist/learnt.mjs --terminal
```

Use the host's `--port` and `--data-dir` if you customized them. The host stays
on loopback. A private local socket under the library folder (or a per-user directory in
`/tmp` for long paths) hands the terminal
a single-use launch token, which it exchanges for the same kind of in-memory
session as the Mac app.

The terminal opens the most recent lesson, including lessons started in the
browser or Mac app. Use `:lessons` and `:open <number>` to switch. Type a line to
save it as the terminal's message draft, `:send` to send it, and `:show` to
refresh the transcript, question, draft, and diagram. The terminal keeps its
own per-lesson composer draft and shows committed tutor replies as they arrive.
Math appears as LaTeX source. For a typed question, use `:check <answer>`.
For a choice question, use `:choose 1 3` to save a selection and resume it later,
`:choose` to clear it, and `:check` to submit it. You can also submit choice
numbers directly with `:check 1 3`.
Use `:freeform` to pause the open question and practice in conversation. Type
your message and use `:send`, then use `:return` to reopen the question with
its saved answer draft. If the question changed while paused, the terminal
opens its latest version with any draft saved for that version.
For a code question, enter `:code`, type your code across as many lines as needed,
then enter `:save` on its own line to keep a draft. A new terminal session shows
the saved code. Use `:check` to submit it, or use `:code` to enter a replacement.
In code entry, `:check` submits directly and `:cancel` discards the current edits.
To clear saved code, enter `:code` and then `:save` with an empty buffer.
For a diagram question, review the ring centers, radii and candidate marks,
place candidates with `:mark <x> <y>`, and use `:check` to submit them. Use
`:skip` to move past an open question without submitting an answer. Type `:help`
for the full command list.

Use `:bank` to list saved cards across lessons or `:bank <query>` to search by
topic, lesson, or goal. Use a number from the latest list with `:revisit <number>`
to read the original exchange, frozen diagram, first answer, tutor correction,
and any linked practice attempts. Use `:bank-practice <number>` to open the card’s lesson
and ask the tutor for a fresh question on the same skill. Use `:show` when the
tutor finishes and `:check` to submit your answer. If the start receipt is lost,
use `:retry` to recover the same request.

## Curated catalog releases

The host ships with a starter catalog. To load additional curated releases, set
`LEARNT_CATALOG_URL` to the trusted HTTPS URL of a static catalog document before
starting the host. For local development, the loopback equivalent is supported.
For example, serve the repository's `catalog/` folder with
`python3 -m http.server 8010 --bind 127.0.0.1 --directory catalog`, then start the
built host with `LEARNT_CATALOG_URL=http://127.0.0.1:8010/index.json npm start`.
Reopen or reload Catalog to discover changes on the running host.

Publish teaching prompt collections in the optional `promptCollections` array
so older hosts can continue reading the lesson packs and tools in `packages`.
Collections declare empty permissions, include 1–100 prompts with a title and
instructions, and can list suggested activities and lesson pack dependencies.
The Catalog checks host compatibility and any declared hash before offering a
JSON download. Import that file from Settings → Prompts.

The document has `schemaVersion: 1` and a `packages` array of complete manifests.
It is limited to 4 MiB. Publish changed manifests under new package versions
and keep any earlier releases you want learners to discover in the array.
Capabilities must use tools and engines already supported by the host.
Releases can declare `compatibleHost` with stable `minimum` (inclusive) and
`before` (exclusive) versions. The host compares the range with the version in
`host/package.json`. A release can declare `contentHash` as the lowercase
SHA-256 hex digest of its full manifest with `contentHash` omitted. Hash compact
JSON with recursively sorted object keys, original array order, and non-ASCII
characters escaped (Python `json.dumps(manifest, sort_keys=True, separators=(",", ":"))`).
The digest covers the inline release and its tool references. Preview and install
check declarations on the release and the tools it needs. Existing manifests can
omit either field.

If the feed is unavailable or invalid, the host keeps its last valid catalog
for that run. The bundled releases, installed library, and private pack
imports with locally available dependencies work offline after restart.

An activity can list `assetIds` that reference the pack’s `assets` entries.
Each entry has an `id`, `title`, `sourceIds`, `mime`, SHA-256 `hash` of the
file bytes, and base64 `data`. Assets use the host’s PNG, JPEG, or WebP image
format, which also covers rendered pages from PDF attachments. The existing
512 KiB lesson-pack limit includes the encoded files. In Installed packages,
choose the activities to share, then preview the export to review missing files
and omit individual files.

## Native Mac client (macOS)

### Standalone installation

Extract `learnt-macos-arm64.zip` on Apple Silicon or `learnt-macos-x64.zip` on Intel, move `learnt.app` to Applications, and open it. The app starts its embedded Node runtime and local host and serves the bundled classroom assets on loopback. It requires no Node install, Terminal session, Xcode, or Metro at runtime. A second copy of the same release joins the existing host for that library. The host closes its SQLite connection and listener after the last app quits.

The standalone app opens in **Demo** by default. To use your existing provider sign-in, install DAEX in Applications and save a plain-text file named `tutor.json` in your learnt library folder with the contents `{"adapter":"daex"}`. Quit all learnt windows for that library, then reopen the app. **Settings → Models** shows readiness and the available models. If DAEX or a signed-in provider is unavailable, learnt shows its readiness status. To switch back to **Demo**, set the file to `{"adapter":"demo"}` or remove it, then quit and reopen learnt. The file holds the adapter choice. Provider sign-in stays on the Mac, and the choice applies only to the library containing the file.

The app uses `~/Library/Application Support/learnt`. Quit other learnt versions and developer hosts before replacing the installed app. On the first launch against an existing library and when the package release changes, learnt saves a private snapshot to `upgrade-backups/` inside the library before running migrations. It will stop startup if the snapshot fails. Each completed snapshot is a separate library with `library.sqlite3` and its referenced assets. To inspect one independently, pass `--data-dir /absolute/path/to/snapshot` to the installed app executable. That opens the copy for normal use and can write to it.

Run `make mac-package` on a Mac with the build prerequisites below and the root npm workspaces installed. The ZIP is written to `dist/mac/`, for the build machine's architecture. The main CI workflow also uploads an Apple Silicon ZIP as an internal test artifact. Local and CI builds use ad-hoc signing. For public distribution, build with `LEARNT_MAC_SIGN_IDENTITY` set to a Developer ID Application identity, then notarize the ZIP, staple the app, and recreate the ZIP. See [Apple's distribution guide](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution).

### Development builds

A minimal React Native for macOS window on the same host: lesson list, a lesson opened from its snapshot and kept live from its event stream, and a composer. It reuses `shared/` (protocol types, reconciliation, the host client and lesson feed). `macos/` is its own npm package, not a workspace, because it pins React 19 for react-native-macos.

```sh
make mac-install  # npm deps, then CocoaPods from macos/Gemfile.lock on Ruby 3.3 (brew install ruby@3.3)
make mac          # Release build, JS bundled in (about 5 min clean); output in Xcode DerivedData
make run-mac      # host + browser + Mac window, both signed in on one library
```

The launcher hands the app a single-use launch token in its environment, or (for `--no-open`) in a launch file under `~/Library/Application Support/learnt/launch` (folder 0700, file 0600, read and deleted by the app before use); the app trades it at `POST /api/v1/auth/native` for a bearer token kept in memory only. The handoff trusts processes running under the learner’s OS account. A process with access to the launch file can redeem it first. Quitting discards the app’s bearer. The host expires idle bearers after 12 hours. Reopen the app through the launcher. A host restart also signs it out.

## Pair a phone

On Home, **Devices** opens **Settings → Devices and connection**. **Pair a device** shows a QR code and a single-use code (`XXXX-XXXX`, Crockford base32 without I, L, O, U; valid five minutes), the Mac's fingerprint, the addresses a phone can use and a `learnt://pair?host=…&code=…&fp=…` link. The phone sends `POST /api/v1/auth/pair {code, name}` (no `Origin`) and gets its own bearer token. The host keeps only its SHA-256, so the token survives host restarts until the device is revoked from Settings. Revoking ends the device's HTTP access (401) and closes its open event sockets with code 4401. A device bearer can use the lesson API and the event socket but can't manage devices. Five wrong codes burn the active code. More than 20 failed attempts a minute refuses all attempts for a while.
In **Devices and connection**, use **Test connection** to check the Mac’s listener or relay and view its latency. Turning off a route closes its active connections. Paired iPhones with another reachable route reconnect there. A direct listener test checks reachability from the Mac. The phone must still be on a network that can reach the address.

In **Library and data**, review storage and sort through referenced and unreferenced assets. The native Mac app can save and open personal backups and manage its offline downloads. Export ZIP saves current study material as Markdown, canvas SVG and stored images. To delete a lesson, preview the affected content and confirm. The preview protects lessons with saved cards, study-plan links or explorations.


A host fingerprint is the first 10 bytes of SHA-256 of the host's persistent ID, in uppercase hex, as five groups of four separated by `-`. The phone pins it at pairing.

Without `--lan` the host stays on `127.0.0.1`, which the iOS simulator on the same Mac can reach. With `--lan` it also accepts connections on the Mac's LAN (and Tailscale) addresses. Those connections may only reach `/api/v1` and the event socket, must not send `Origin` or a cookie, must use the address they connected to as `Host`, and must authenticate with a device bearer. The browser and the Mac app stay on loopback. LAN traffic is plain HTTP, so use it only on a trusted network or over Tailscale until the relay adds TLS.

```sh
node host/dist/learnt.mjs --no-open --lan --print-pairing   # prints the code, fingerprint and link
curl -s -X POST http://127.0.0.1:8765/api/v1/auth/pair -H 'content-type: application/json' \
  -d '{"code":"ABCD-EFGH","name":"Test phone"}'              # → {token, deviceId, hostId, fingerprint, hostName}
```

## Photos and library backups

Use **Add photo** on the canvas, paste an image while the canvas is focused,
or drop an image onto the canvas. **Camera** opens a live preview on desktop or the capture picker on touch devices. Import accepts still PNG, JPEG and WebP up to 12 MB and 24
megapixels. The Mac host imports still HEIC photos as JPEG. Tagged photos have
their metadata removed and orientation applied.

Select the photo and choose **Transcribe**. Select a line to edit its LaTeX,
confirm an uncertain reading, or ask the tutor about that exact line.
**Find equation** on Home searches the library. The same control inside a
lesson searches that lesson.

To back up a library to a new directory, run:

```sh
node host/dist/learnt.mjs --data-dir /path/to/library --backup /path/to/new-backup
```

The command also works while the host is running. The destination contains
`library.sqlite3` and any photos referenced by canvas history. Open the copy
with `--data-dir /path/to/new-backup` to inspect it separately. It has its own
sign-in and tutor session.

## Development relay

See the [relay guide](relay/README.md) for passkey sign-in, deployment and the live verification command.

## Checks

Install the browser used by the learner journeys once after `npm ci` with
`npx playwright install --only-shell chromium`. On Linux, add `--with-deps` to
install the browser's system libraries as CI does.

```sh
make check        # typecheck + tests + production build (what CI runs; same as `npm run check`)
make test         # workspace tests and browser learner journeys
make mac-typecheck mac   # the Mac client (macOS only; CI runs it in a separate macOS job)
```

Run `npm run test:e2e` for just the browser journeys or `npm run test:unit` for
just the workspace tests. See [learner journeys](spec/learner-journeys.md) for
acceptance criteria and native equivalents.

## Layout

```
host/     TypeScript on Node 26 · node:http + ws · node:sqlite: launcher, auth, library, API, event stream, in-process tutor
bridge/   TypeScript: tutor adapters the host imports in-process (demo, S01 seam for DAEX SDK)
web/      TypeScript · React · Vite: Home and Classroom
shared/   @learnt/protocol: TypeScript protocol types, reconciliation, host client + lesson feed, shared JSON fixture
macos/    React Native for macOS: the native Mac client (own package; Xcode project in macos/macos)
spec/     PRD and design mockups
```

### Host API (`/api/v1`)

| | |
|---|---|
| `GET /auth/bootstrap?token=…` | Redeem the launcher's one-time token. Sets `learnt_session` (HttpOnly, SameSite=Strict) and redirects to `/`. |
| `POST /auth/native` | Native client only: `Authorization: Bearer <launch token>`, no `Origin`. Returns `{token, expiresIn}`, a bearer session held in memory (12 h idle). |
| `GET /session`, `GET /tutor` | Session check; adapter readiness and catalog. |
| `GET /health`, `GET /diagnostics` | Authenticated liveness and local readiness checks. Diagnostics reports host reachability, SQLite library readability, and configured tutor readiness (including demo mode) independently. A `200` means the host answered, even if a check failed. |
| `GET /lessons`, `POST /lessons` | List lessons; create one (`{commandId, title}`, idempotent). |
| `POST /assets`, `GET /assets/{hash}` | Store or retrieve photo bytes with a session. Send the upload as a raw image body. |
| `GET /equations?q=…` | Find equations across the library. |
| `GET /lessons/{id}/snapshot` | Lesson, turns, messages and `latestSequence`. |
| `POST /lessons/{id}/commands` | `message.send {commandId, text, purpose?}` or `turn.cancel {commandId, turnId}`. A `purpose` of `math_answer` marks a learner message containing one equation. Returns `{commandId, lessonId, sequence, result}`. |
| `GET /lessons/{id}/equations?q=…` | Up to 50 whitespace-insensitive LaTeX substring matches from committed messages and live canvas text in this lesson. Each match includes its source, display mode, record kind and ID. |
| `GET /continue?client=…` | What Home offers to resume for this client: the latest lesson (by last change or this client's last visit), its last learner message and tutor reply, the latest turn status and this client's draft. |
| `GET /lessons/{id}/reading?client=…`, `PUT /lessons/{id}/reading` | Per-client reading state: `draft`/`draftAt`, transcript `anchor` (`{messageId, offset, atEnd}`)/`anchorAt`, `opened`. Each part keeps the newest write (by the client's `…At` clock). Not a command: no receipt, no event. `message.send` may carry `clientId` and the submitted `draftAt` to consume that draft revision atomically when the message commits. |
| `POST /auth/pair` | Phone pairing: `{code, name}`, no session and no `Origin`. Returns `{token, deviceId, hostId, fingerprint, hostName}`, the device's persistent bearer. A wrong, expired or used code gets `401 pairing_failed`. Too many attempts get `429 pairing_rate_limited`. |
| `GET /devices` | Browser or Mac app only, never a device (403): `{devices: [{id, name, createdAt, lastSeenAt}], pairing: {code, expiresAt, fingerprint, hostName, urls, link} \| null, fingerprint, lan: {enabled, urls}}`. |
| `POST /devices/pairing`, `DELETE /devices/pairing` | Issue a new pairing code, replacing the previous one: `{code, expiresAt, fingerprint, hostName, urls, link}`. Cancel the active code. |
| `DELETE /devices/{id}` | Revoke a paired device: `{id, revokedAt}`. Its token stops working and its sockets close with 4401. |
| `WS /events` | Send `{kind:"subscribe", lessonId, afterSequence}`. The host replays later events in order, sends `subscribed`, then streams live events and transient `delta` frames. |

Every API call, and the WebSocket, needs a session (the cookie, or the native client's or a paired device's `Authorization: Bearer`) and a loopback `Host`. A sent `Origin` must match; cookie-authenticated writes and WebSockets must send one. `GET /session` also returns the host `fingerprint` and `client` (`browser`, `native` or `device`). With `--lan`, connections on a LAN address follow the stricter rules in [Pair a phone](#pair-a-phone).

### Guarantees

- **One transaction per command.** The command receipt, domain rows and events commit together, and events are published only after the commit. Writes go through one serialized SQLite connection with foreign keys on.
- **Idempotent commands.** Resending a command ID with the same payload returns the original receipt and does nothing else. Reusing an ID with different content gets `409 command_id_reused`.
- **Ordered events.** Each lesson has a monotonic sequence with no gaps. Clients subscribe from their snapshot's sequence and ignore sequences they already applied (`shared/src/reconcile.ts`).
- **Streaming is provisional.** Token deltas are never stored. The committed `turn.completed` message replaces the preview. Stop marks the turn interrupted at once and the host ignores any later output from it. A turn still streaming when the host stops is marked interrupted on the next start, and the learner's message is kept.

### Tutor adapters

The host loads one adapter in-process by name (`--adapter`) and drives it through `TutorAdapter` in `bridge/src/adapters/types.ts`: `catalog`, `readiness`, `openThread`, `send` (streaming through a `TurnSink`: `delta`, `completed`, `cancelled`, `error`), `cancel` and, on shutdown, `dispose`. There is no separate bridge process. Errors carry `code`, `message`, `recoverable` and an optional `recovery` hint (`retry`, `choose_model`, `sign_in`, `install`, `wait_for_turn`, `none`), which the host stores on `turn.failed`. An adapter that can't load leaves the host running and reports the tutor as unavailable; its turns fail with `tutor_unavailable`.

### Protocol fixture

`shared/fixtures/protocol.json` holds one example of every command, event and frame. The shared types (`shared/test`) and the host's runtime validators (`host/test/protocol-fixture.test.ts`) both check it, and the React Native iOS target uses those same shared types, so no side can drift apart silently.

## Not yet

React Native macOS, canvas objects and editing, goals, search, the React Native iOS app, and canvas view state (viewport, selection, split) on the host. The split currently lives in `localStorage`.

## License

Open source under the [MIT License](LICENSE).
