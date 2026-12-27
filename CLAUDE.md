# Bluetooth 2-Player Minigames — Android only

A party-game app where two Android phones play minigames over a direct Bluetooth
link. No internet, no server, no account. One phone hosts, one joins.

Transport is **Bluetooth Classic RFCOMM** (not BLE) because it gives socket-like
throughput and ~20–40ms RTT, which is what makes real-time games possible.
BLE is used for *discovery only*. iOS is out of scope — it cannot do RFCOMM.

## Stack

- React Native + Expo **dev build** (never Expo Go — native modules required)
- TypeScript, `strict: true`
- Zustand for app/UI state, plain reducers for game simulation
- react-native-skia for real-time rendering, Reanimated worklets for the tick loop
- MMKV for local persistence
- Kotlin for the Bluetooth native module

## Architecture

```
transport/    RFCOMM socket + FakeTransport. Knows nothing about games.
protocol/     Framing, binary codec, handshake, seq/ACK, clock sync.
framework/    Tick loop, rollback buffer, GameModule interface, lobby FSM.
games/        One folder per game. Pure reducers.
ui/           Screens, lobby, HUD.
native/       Kotlin RFCOMM module (PROTECTED — see below).
```

**Dependencies point one direction only: games → framework → protocol → transport.**
A game module must never import anything from `transport/` or `protocol/`.
If you find yourself wanting to, the `GameModule` interface is missing something —
say so instead of reaching through the layers.

## Hard invariants

These are not style preferences. Violating any of them produces bugs that appear
30 seconds into a match on real hardware with no stack trace.

### Determinism (required for rollback netcode)

- Simulation math is **integer / fixed-point only**. Q16.16 via `number`
  integers, helpers in `framework/fixed.ts`. No floats anywhere under `games/`
  or `framework/sim/`.
- No `Math.random()`. Randomness comes from the seeded xorshift32 PRNG carried
  **inside game state**, seeded from the handshake.
- No `Date.now()`, `performance.now()`, or any wall clock inside simulation.
  Sim advances by tick number only.
- No iteration over `Object.keys()` / `Set` / `Map` where order affects results.
  Use sorted arrays with explicit comparators.
- Same inputs + same seed **must** produce an identical state hash on both
  devices. This is enforced by tests; do not weaken the test to make it pass.

### Network timing

- The send loop runs at a **fixed rate (60 Hz) and never stops**, even when
  nothing is happening. Idle keepalive ticks are mandatory.
  Do not "optimize" this into event-driven sending — Android drops idle
  Bluetooth links into sniff mode and the next packet arrives 100ms+ late.
- The send queue **coalesces**: if a write is still pending, *replace* the
  queued payload. Never append, never buffer a backlog. Appending causes
  unbounded latency growth (bufferbloat) — a 30ms link becomes 300ms.
- Wire format is **binary, under 100 bytes per packet**. No JSON in the
  realtime path. JSON is acceptable only for lobby/handshake messages.
- No heap allocations inside the tick loop. Reuse buffers. A GC pause at the
  wrong moment is a visible hitch.

### Protocol

- The host owns the match lifecycle: starting rounds, rematches.
- Turn-based games (`MatchController`): host is authoritative for game state.
  Guest predicts locally and reconciles.
- Realtime games (`RealtimeController`): both phones simulate the same two input
  streams with rollback, neither overrides the other, and state hashes verify
  they agree. Results are read from confirmed ticks only, never from a guess.
- Every packet carries a sequence number and tick number.
- The handshake carries a **protocol version byte**. Any change to the wire
  format requires bumping it and updating `docs/wire-format.md` in the same
  commit. Mismatched versions must refuse to connect with a clear message,
  never half-connect.

### Android

- `minSdk = 24`. Target current.
- Runtime permissions: `BLUETOOTH_SCAN` (with `neverForLocation`),
  `BLUETOOTH_ADVERTISE`, `BLUETOOTH_CONNECT`. Do **not** request
  `ACCESS_FINE_LOCATION` — it hurts onboarding and we don't need it.
- Use **insecure** RFCOMM (`createInsecureRfcommSocketToServiceRecord`) to skip
  the system pairing dialog.
- Service UUID is fixed and must never change: see `native/constants.kt`.
- A foreground service keeps the socket alive when the screen goes off.

## Testing

- Everything above the transport layer must be testable against `FakeTransport`,
  the in-memory implementation with injectable latency, jitter, reorder and loss.
  Target profiles: `good` (30ms), `typical` (40ms ±25ms), `bad` (150ms, 2% loss).
- `npm test` must pass before you say a task is done. Do not report success on
  a red suite.
- Determinism suite: `npm run test:determinism` replays recorded input logs on
  two independent sim instances and asserts matching state hashes per tick.
- New protocol or sim behaviour ships with a test. UI-only changes do not need one.

## Working rules

**If you cannot reproduce a bug in a test, stop and tell me.**
Do not guess at Bluetooth or OEM radio behaviour you cannot observe from this
machine. Speculative fixes to the transport layer ("try increasing the buffer")
are worse than no fix — they churn the one part of the codebase that is hardest
to verify. Reproduce it in `FakeTransport` or hand it back to me for hardware
debugging.

**Protected path: `native/` and `android/app/src/main/java/**/bluetooth/**`.**
This is hand-verified code that no test covers. Propose a diff and explain the
reasoning; do not edit it directly.

**Ask before:** changing the wire format, changing the `GameModule` interface,
adding a dependency, or changing anything in the send/tick loop timing.

## Commands

```bash
npm test                  # full suite
npm run test:determinism  # sim divergence check
npm run typecheck
npm run lint

npx expo run:android      # build + install to connected device
npm run bench             # parse BTGAME_METRIC lines from both devices via adb
```

Two devices are usually attached over USB. Target them explicitly:

```bash
adb devices
adb -s <serial> install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s <serial> logcat -s BTGAME:V
adb -s <serial> shell input tap <x> <y>
```

## Logging

Metrics go to logcat as structured lines so they can be parsed by `npm run bench`.
Keep this format stable:

```
BTGAME_METRIC rtt_p50=31 rtt_p95=74 rtt_p99=188 jitter=22 queue=0 rollbacks=3 tick=1840
```

Never report averages for RTT. p99 is what ruins a match; p50 hides it.

## Conventions

- Named exports, no default exports.
- Errors are returned as values in transport/protocol code, thrown only in UI.
- Comments explain *why*, not *what* — especially around anything that looks
  like it could be simplified but can't (the keepalive loop, the coalescer).
