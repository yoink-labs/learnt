# DAEX tutor adapter (S01)

Runs the tutor on the learner's own provider sign-ins through
`@daex-dev/sdk`. The SDK spawns an embedded DAEX runtime
(`daex runtime run --profile embedded`) and exposes chats as durable threads.

```bash
make check                                  # includes the fake-SDK unit tests
make run ARGS="--adapter daex"              # real tutor in the browser classroom
npm run probe:daex -w bridge                # live end-to-end check on this Mac
npm run probe:daex -w bridge -- --model anthropic/claude-sonnet-5-5 --log /tmp/probe.log
```

## Layers

| File | Role |
|---|---|
| `adapter.ts` | `DaexAdapter`: the `TutorAdapter` (`../types.ts`) the host runs in-process. One DAEX thread per lesson (`learnt-lesson-<lessonId>`), default model, sink streaming, cancel, protocol errors. |
| `session.ts` | `DaexSession`: catalog-checked threads, `send` → `TurnStream`, cancel, model switch. Used by the adapter and the probe. |
| `turn.ts` | `TurnRecorder`: SDK envelopes of one turn → started / delta / completed / cancelled / failed. |
| `errors.ts` | SDK error codes and runtime error categories → `TutorError` (code, retryable, recovery) → protocol `BridgeErrorBody`. |
| `sdk.ts` | The SDK slice used (so tests pass a fake), client options, pinned versions. |

## Pinned versions

| Piece | Version | Where |
|---|---|---|
| `@daex-dev/sdk` | 0.8.2 (exact) | `bridge/package.json`, `PINNED_SDK_VERSION` |
| DAEX runtime tested | 1.2.138-beta.45 | `TESTED_RUNTIME_VERSION`; SDK accepts `>=1.2.82 <2.0.0` |

The client runs with `requireCompatibleRuntime: true` and `allowDownload: false`:
a missing or out-of-range runtime is a `runtime_unavailable` error and the
tutor shows as not ready, never a silent download. `readiness().detail` notes an
untested runtime build. The SDK stays external to the esbuild bundle and is
loaded from `node_modules` (the host bundle keeps it external too).

## Configuration

| Env | Default | |
|---|---|---|
| `LEARNT_DATA_DIR` | set by the host | Base for SDK state and the provider workspace |
| `LEARNT_DAEX_HOME` | `<data dir>/daex` | SDK home (thread keys, runtime socket) |
| `LEARNT_DAEX_MODEL` | first signed-in provider's default (Claude, then Codex, then others) | Tutor model for new lessons |
| `LEARNT_DAEX_RUNTIME` | `daex` on `PATH` | Pin a runtime binary (the packaged app will, S24) |

`useMachineLogin: true` uses the Mac's existing provider logins. Threads open
with `permissions: { fallback: "deny" }`: the provider's own file, shell and web
tools are never offered to a tutor. Lesson tools arrive as MCP servers later.

## Runtime behaviour the adapter relies on (observed live)

- Every event arrives on both the `event` and `status` channels; the adapter listens on `event` only.
- `text` events are deltas. A turn ends with `done { status: completed | interrupted | failed }`.
- `interrupt()` ends the turn with `done { status: "interrupted" }` within milliseconds.
- **An unknown model id is accepted by `threads.open`.** The first turn then fails
  with the reason as a `text` event and no `error` event. So `openThread` checks
  the live catalog first (`model_unavailable`), and a failed turn without an
  `error` event is classified from its text.
- `open(key)` resumes an existing key with its stored model and instructions, so
  a host restart continues the provider conversation. The host's lesson history
  is only given to a brand-new thread (e.g. after the SDK home was reset).
- After `setModel` on a thread whose last turn failed, the provider can answer
  the failed message as well as the new one (the transcript is replayed). S15
  handoff should account for this.

## Errors

Every error reaches the host as `{ code, message, recoverable, recovery? }`.
`recovery` is `retry`, `choose_model`, `sign_in`, `install`, `wait_for_turn` or
`none`. A turn that started never throws: it ends with `turn.error`.
