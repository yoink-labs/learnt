# learnt

A personal classroom with a persistent canvas and a tutor that builds on what you have shown you understand. A Mac hosts your library and model sessions; the first release runs in a browser on that Mac.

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
| `--port` | `8765` (`LEARNT_PORT`) | Loopback port. The host never binds a public interface. |
| `--data-dir` | macOS `~/Library/Application Support/learnt`, Linux `~/.local/share/learnt` (`LEARNT_DATA_DIR`) | Library folder (`library.sqlite3`). `make dev` uses `./.learnt-data`. |
| `--adapter` | `demo` (`LEARNT_ADAPTER`) | `daex` uses the Mac's signed-in providers through the DAEX runtime (`daex` on `PATH`). Without one signed in, the tutor shows as unavailable. |
| `--backup <new-dir>` | off | Save a consistent copy of the library and referenced photos, then exit. |
| `--no-open` | off | Print the sign-in link without opening a browser. |
| `--dev` | off | Also accept the Vite origin `127.0.0.1:5173` and point the link there. |
| `--terminal-access` | off | Allow the host's OS account to sign in from the terminal. |
| `--terminal` | off | Join a running host's terminal classroom. Pass the same port and library folder as the host. |
| `--mac-app <app>` | none | Also open the native Mac client (a built `learnt.app`), signed in with its own single-use launch token in its environment. With `--no-open`, write the token to a private launch file and print `open -n <app> --args --launch-file <path>` instead. |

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
For a diagram question, review the ring centers, radii and candidate marks,
place candidates with `:mark <x> <y>`, and use `:check` to submit them. Type
`:help` for the full command list.

## Native Mac client (macOS)

A minimal React Native for macOS window on the same host: lesson list, a lesson opened from its snapshot and kept live from its event stream, and a composer. It reuses `shared/` (protocol types, reconciliation, the host client and lesson feed). `macos/` is its own npm package, not a workspace, because it pins React 19 for react-native-macos.

```sh
make mac-install  # npm deps, then CocoaPods from macos/Gemfile.lock on Ruby 3.3 (brew install ruby@3.3)
make mac          # Release build, JS bundled in (about 5 min clean); output in Xcode DerivedData
make run-mac      # host + browser + Mac window, both signed in on one library
```

The launcher hands the app a single-use launch token in its environment, or (for `--no-open`) in a launch file under `~/Library/Application Support/learnt/launch` (folder 0700, file 0600, read and deleted by the app before use); the app trades it at `POST /api/v1/auth/native` for a bearer token kept in memory only. The handoff trusts processes running under the learner’s OS account. A process with access to the launch file can redeem it first. Quitting discards the app’s bearer. The host expires idle bearers after 12 hours. Reopen the app through the launcher. A host restart also signs it out.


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

## Checks

```sh
make check        # typecheck + vitest + production build (what CI runs; same as `npm run check`)
make test         # vitest only: protocol, reconciliation, adapters, host, web helpers
make mac-typecheck mac   # the Mac client (macOS only; CI runs it in a separate macOS job)
```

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
| `GET /lessons`, `POST /lessons` | List lessons; create one (`{commandId, title}`, idempotent). |
| `POST /assets`, `GET /assets/{hash}` | Store or retrieve photo bytes with a session. Send the upload as a raw image body. |
| `GET /equations?q=…` | Find equations across the library. |
| `GET /lessons/{id}/snapshot` | Lesson, turns, messages and `latestSequence`. |
| `POST /lessons/{id}/commands` | `message.send {commandId, text, purpose?}` or `turn.cancel {commandId, turnId}`. A `purpose` of `math_answer` marks a learner message containing one equation. Returns `{commandId, lessonId, sequence, result}`. |
| `GET /lessons/{id}/equations?q=…` | Up to 50 whitespace-insensitive LaTeX substring matches from committed messages and live canvas text in this lesson. Each match includes its source, display mode, record kind and ID. |
| `GET /continue?client=…` | What Home offers to resume for this client: the latest lesson (by last change or this client's last visit), its last learner message and tutor reply, the latest turn status and this client's draft. |
| `GET /lessons/{id}/reading?client=…`, `PUT /lessons/{id}/reading` | Per-client reading state: `draft`/`draftAt`, transcript `anchor` (`{messageId, offset, atEnd}`)/`anchorAt`, `opened`. Each part keeps the newest write (by the client's `…At` clock). Not a command: no receipt, no event. `message.send` may carry `clientId` and the submitted `draftAt` to consume that draft revision atomically when the message commits. |
| `WS /events` | Send `{kind:"subscribe", lessonId, afterSequence}`. The host replays later events in order, sends `subscribed`, then streams live events and transient `delta` frames. |

Every API call, and the WebSocket, needs a session (the cookie, or the native client's `Authorization: Bearer`) and a loopback `Host`. A sent `Origin` must match; cookie-authenticated writes and WebSockets must send one.

### Guarantees

- **One transaction per command.** The command receipt, domain rows and events commit together, and events are published only after the commit. Writes go through one serialized SQLite connection with foreign keys on.
- **Idempotent commands.** Resending a command ID with the same payload returns the original receipt and does nothing else. Reusing an ID with different content gets `409 command_id_reused`.
- **Ordered events.** Each lesson has a monotonic sequence with no gaps. Clients subscribe from their snapshot's sequence and ignore sequences they already applied (`shared/src/reconcile.ts`).
- **Streaming is provisional.** Token deltas are never stored. The committed `turn.completed` message replaces the preview. Stop marks the turn interrupted at once and the host ignores any later output from it. A turn still streaming when the host stops is marked interrupted on the next start, and the learner's message is kept.

### Tutor adapters

The host loads one adapter in-process by name (`--adapter`) and drives it through `TutorAdapter` in `bridge/src/adapters/types.ts`: `catalog`, `readiness`, `openThread`, `send` (streaming through a `TurnSink`: `delta`, `completed`, `cancelled`, `error`), `cancel` and, on shutdown, `dispose`. There is no separate bridge process. Errors carry `code`, `message`, `recoverable` and an optional `recovery` hint (`retry`, `choose_model`, `sign_in`, `install`, `wait_for_turn`, `none`), which the host stores on `turn.failed`. An adapter that can't load leaves the host running and reports the tutor as unavailable; its turns fail with `tutor_unavailable`.

### Protocol fixture

`shared/fixtures/protocol.json` holds one example of every command, event and frame. The shared types (`shared/test`) and the host's runtime validators (`host/test/protocol-fixture.test.ts`) both check it, and the iOS app's Codable models will be validated against it too, so no side can drift apart silently.

## Not yet

React Native macOS, canvas objects and editing, goals, search, the native Swift iOS app, and canvas view state (viewport, selection, split) on the host. The split currently lives in `localStorage`.
