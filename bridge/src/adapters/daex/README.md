# DAEX tutor adapter (S01)

Connects learnt's model bridge to the learner's own provider sign-ins through
`@daex-dev/sdk`. The SDK spawns an embedded DAEX runtime
(`daex runtime run --profile embedded`) and exposes chats as durable threads.

```bash
cd bridge
npm install
npm test               # fake-SDK unit tests: stream, cancel, error mapping
npm run probe:daex     # live run on this Mac (needs a signed-in provider)
npm run probe:daex -- --model anthropic/claude-sonnet-5-5 --log /tmp/probe.log
```

## Pinned versions

| Piece | Version | Where |
|---|---|---|
| `@daex-dev/sdk` | 0.8.2 (exact) | `package.json`, `PINNED_SDK_VERSION` |
| DAEX runtime tested | 1.2.138-beta.45 | `TESTED_RUNTIME_VERSION`; SDK accepts `>=1.2.82 <2.0.0` |

The client runs with `requireCompatibleRuntime: true` and `allowDownload: false`:
a missing or out-of-range runtime is a `runtime_unavailable` error, never a
silent download. `readiness().runtime.tested` shows drift from the tested build.
Set `LEARNT_DAEX_RUNTIME` to pin a binary (the packaged app will, in S24); otherwise
the SDK uses the `daex` on `PATH`. `useMachineLogin: true` uses this Mac's
existing Claude/Codex/… logins. SDK state lives in
`~/Library/Application Support/learnt/daex` (`LEARNT_DAEX_HOME`).

## Runtime behaviour the adapter relies on (observed in the live probe)

- Every event arrives on both the `event` and `status` channels. The adapter listens on `event` only.
- `text` events are deltas. A turn ends with `done { status: completed | interrupted | failed }`.
- `interrupt()` ends the turn with `done { status: "interrupted" }` within milliseconds.
- **An unknown model id is accepted by `threads.open`.** The first turn then fails
  with the reason as a `text` event and no `error` event. So `openThread` checks
  the live catalog first (`model_unavailable`), and a failed turn without an
  `error` event is classified from its text.
- After `setModel` on a thread whose last turn failed, the provider can answer
  the failed message as well as the new one (the transcript is replayed). S15
  handoff should account for this.

## Contract

`contract.ts` holds the adapter interface and the JSON-safe `TurnEvent` /
`BridgeErrorPayload` types the stdio protocol will carry. Every error has
`code`, `retryable` and a `recovery` hint (`retry`, `choose_model`, `sign_in`,
`install`, `wait_for_turn`). A turn that started never throws: it ends with
`turn.failed` carrying the error.
