# Bluetooth Games

Two Android phones play minigames over a direct Bluetooth link. There is no
internet connection, no server and no account. One phone hosts and the other
joins.

Bluetooth Classic **RFCOMM** carries the game data (~20–40 ms round trip).
BLE is only used to find the other phone. iOS is out of scope, because it
cannot do RFCOMM.

## Status (v0.1.0, wire protocol v2)

| Layer | State |
|---|---|
| `transport/` | Transport interface plus `FakeTransport`: an in-memory link with adjustable latency, jitter, loss, reordering and fragmentation. |
| `protocol/` | Done. Binary framing, handshake with a version check, reliable channel, RTT and clock sync, and a 60 Hz send loop that coalesces writes. |
| `framework/` | Done. `GameModule` interface, 60 Hz tick loop, host-authoritative turn loop, rematch, graceful leave, FNV-1a state hashing, replay harness. |
| `games/` | Tic-tac-toe, the first game. |
| `ui/` | Demo screen: you play tic-tac-toe against a simulated second phone (see below), plus the messages shown when a match ends. |
| `native/` (Kotlin RFCOMM module) | **Not written yet.** |

**What this means in practice:** everything above the radio runs and is
tested on this machine against `FakeTransport`. On a phone, the app runs a
**demo**. You play tic-tac-toe as the host against a simulated second phone
that runs inside the same app, linked by `FakeTransport` with a latency
profile you choose. Everything between the two players is the real stack:
handshake, framing, reliable channel, keepalives, 60 Hz tick loop and turn
loop. Only the radio is fake. Two real phones cannot play each other until
the native Bluetooth module exists.

## Dependencies

### Toolchain

| Tool | Version | Needed for |
|---|---|---|
| Node.js | 22 LTS (developed on 22.20) | everything |
| npm | 10+ (developed on 11.11) | everything |
| JDK | 17–21 (Android Studio's bundled JBR 21 is verified) | Android builds only |
| Android SDK + platform-tools (`adb`) | current; app `minSdk = 24` (Android 7.0) | Android builds only |
| 2 Android phones, USB debugging on | Bluetooth Classic capable | on-device play (later) |

You do **not** need Android Studio, a JDK or a phone to run the tests or the
simulations.

### npm packages (`package.json`)

Runtime:

| Package | Version |
|---|---|
| `expo` | ~58.1.2 |
| `expo-dev-client` | ~58.0.22 |
| `expo-status-bar` | ~58.0.6 |
| `react` | 19.3.0 |
| `react-native` | 0.88.2 |

Dev:

| Package | Version |
|---|---|
| `typescript` | ~6.0.3 (`strict: true`) |
| `vitest` | ^5.1.2 |
| `@vitest/coverage-v8` | ^5.1.2 |
| `eslint` | ^9.39.5 |
| `eslint-config-expo` | ^58.0.4 |
| `@types/react` | ~19.3.0 |

These are planned (see `CLAUDE.md`) but **not installed yet**:
react-native-skia (rendering), Reanimated (tick-loop worklets), Zustand (UI
state), MMKV (storage).

## Setup

```bash
git clone <repo-url> bluetooth-games
cd bluetooth-games
npm install
```

Check that the setup works:

```bash
npm test             # full suite, ~2 s
npm run typecheck
npm run lint
```

All three must pass before any change counts as done.

Vitest prints a `configLoader: 'native'` warning about `vitest.config.ts` on
every run. It does not affect the results: it warns about a planned future
Vite default. Set `VITE_CONFIG_NATIVE_IGNORE_WARNING=true` to hide it.

## Run on a phone (Expo QR code)

The app runs as an Expo **dev build** (our own "Bluetooth Games" development
app), **not Expo Go**. The Bluetooth transport will be custom native code,
and Expo Go cannot load custom native code. You install the dev build once.
After that, you scan Metro's QR code and the JavaScript loads over Wi-Fi.

### 1. One time: build and install the dev build

You need the Android SDK and a JDK. The JDK bundled with Android Studio works.
In PowerShell:

```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
```

**Phone connected over USB** (USB debugging on). This command builds,
installs and launches in one step:

```powershell
npx expo run:android
```

**No cable:** build the APK, then copy
`android\app\build\outputs\apk\debug\app-debug.apk` to the phone and open it
to install. Android will ask you to allow installs from that source.

```powershell
npx expo prebuild --platform android
cd android; .\gradlew assembleDebug; cd ..
```

The `android/` folder is generated and is not committed. Rebuild the dev
build only when native dependencies or `app.json` change. JavaScript changes
never need a rebuild.

### 2. Every time: start Metro and scan

```powershell
npm start
```

1. A QR code appears in the terminal.
2. Open **Bluetooth Games** on the phone. The dev launcher lists the servers
   it finds on the network; tap yours, or scan the terminal's QR code with
   the phone's camera.
3. The demo loads. Saving a file reloads it on the phone.

The phone and the PC must be on the **same Wi-Fi**, and Windows Firewall must
allow Node.js on private networks (port 8081). If the network blocks this,
for example on guest or corporate Wi-Fi, connect over USB instead:

```powershell
adb reverse tcp:8081 tcp:8081
```

Then in the dev launcher, enter `http://localhost:8081`.

### The demo screen

- Tap a cell to move. The simulated friend thinks for about 0.7 s, then
  plays a random free cell.
- The **Good / Typical / Bad** chips switch the fake link's latency profile.
  Switching starts a new match. On **Bad** (150 ms, 2 % loss), your move takes
  a visible moment to be confirmed.
- **Rematch** starts the next round once both sides want one (the friend
  always does). **Leave** sends the goodbye message, and **New match** starts
  over.
- The bottom line shows the link's measured RTT as p50 / p95 / p99. It never
  shows an average.

Code: `ui/DemoScreen.tsx` (the screen) and `ui/demo/localMatch.ts` (wires the
two simulated phones and paces them to the wall clock). The demo is tested
in `ui/__tests__/localMatch.test.ts`.

### Two phones over USB (debugging)

With two phones attached, give each command a target serial:

```bash
adb -s <serial> install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s <serial> logcat -s BTGAME:V
```

## Running the simulation

A "simulation" here means the real `protocol/`, `framework/` and `games/` code
running against `FakeTransport` on virtual time. Two simulated phones play
each other in one process, deterministically, much faster than real time. It
runs through Vitest. There is no separate simulator binary.

### Quick commands

```bash
npm run test:determinism        # determinism suite, < 1 s
npm run test:determinism:full   # same suite, wider sweep (5,000 random tic-tac-toe matches)
npm test                        # everything, including the simulations below
```

Run one simulation file:

```bash
npx vitest run ui/__tests__/match.determinism.test.ts      # tic-tac-toe, host vs guest, over the fake radio
npx vitest run framework/__tests__/match.test.ts           # turn loop: rematch, leave, link loss, desync, ...
npx vitest run games/tictactoe/__tests__/replay.determinism.test.ts
```

Filter by test name with `-t "bad"`, and re-run on save with `npx vitest`.

### What the determinism suite checks

| File | What it simulates |
|---|---|
| `framework/sim/__tests__/replay.determinism.test.ts` | The replay harness itself. Two independent sims are stepped in alternation, and their hashes must match on every tick. A deliberately broken game proves the harness catches a divergence. |
| `games/tictactoe/__tests__/replay.determinism.test.ts` | Recorded tic-tac-toe input logs (`fixtures/*.json`) with pinned final hashes, plus 200 random matches (5,000 in `:full`). |
| `ui/__tests__/match.determinism.test.ts` | A full tic-tac-toe match between two `MatchController`s over `FakeTransport`, each driven by its own 60 Hz `TickLoop`. It runs once per latency profile and goes through 3 rounds with rematches. After every move both phones' state hashes must match, and replaying the host's commit log must reproduce the same final hash. |

### Latency profiles (`transport/fake/profiles.ts`)

| Profile | Round trip | Jitter | Loss |
|---|---|---|---|
| `good` | 30 ms | 0 | 0 % |
| `typical` | 40 ms | ±25 ms | 0 % |
| `bad` | 150 ms | ±50 ms | 2 % |

Any field can be overridden, for example
`{ rttMs: 40, jitterMs: 25, reorder: true, fragment: true }`.

### Simulating a match in your own test

`framework/__tests__/matchHarness.ts` connects a host and a guest over
`FakeTransport` the same way the app will:

```ts
import { matchPair } from '../../framework/__tests__/matchHarness';
import { tictactoe } from '../../games/tictactoe/tictactoe';

const m = matchPair({ host: tictactoe, options: 'bad', seed: 7 });
m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 3000); // handshake + MATCH_START

const me = m.host.snapshot().view!.isMyTurn ? m.host : m.guest;
me.submit({ cell: 4 });                 // take the centre
m.run(500);                             // 500 ms of virtual time at 60 Hz

m.host.stateHash() === m.guest.stateHash();  // both phones agree
m.host.commitLog();                          // replayable input log for this round
```

Because of the import rules below, a test that uses both a game and
`FakeTransport` has to live in `ui/__tests__/`.

### Replaying an input log

An input log is a list of `{ tick, player, input }` entries, sorted by tick
and then by player. Player 0 is the host and player 1 is the guest. For
tic-tac-toe, `input` is the cell index + 1.

```ts
import { compareReplays, replay } from '../../../framework/sim/replay';
import { tictactoe } from '../tictactoe';

const log = [{ tick: 40, player: 0, input: 5 }, { tick: 95, player: 1, input: 1 }];
replay(tictactoe, /* seed */ 2, log, /* ticks */ 200, (tick, hash) => { /* per-tick hash */ });
compareReplays(tictactoe, 2, log, 200).divergedAt; // null = both instances matched on every tick
```

To add a recorded match, drop a JSON file into
`games/tictactoe/__tests__/fixtures/` with `seed`, `ticks`, `log`, the
expected `winner`/`moves`, and `finalHash`. If a golden hash ever changes, the
rules or the serializer changed: bump the game's `version`.

## Architecture

```
transport/   byte-stream link: Transport interface, FakeTransport (+ native RFCOMM, later)
protocol/    framing, binary codec, handshake, reliable channel, RTT/clock sync, ProtocolSession
framework/   GameModule, TickLoop, sim/ (PRNG, hash, replay), match/ (turn loop, lobby FSM, messages)
games/       one folder per game, pure reducers; registry.ts lists them
ui/          App.tsx, DemoScreen.tsx + demo/ (player vs simulated phone), end-of-match messages
docs/        wire-format.md: every byte on the wire
```

Imports only go one way: **games → framework → protocol → transport**. ESLint
enforces this.

The game code is deterministic: integer math only, no `Math.random`, no wall
clock, and no iteration whose order can change. The rules, and the reasons
behind them, are in [`CLAUDE.md`](CLAUDE.md). The wire format, including the
match messages added in v2, is in
[`docs/wire-format.md`](docs/wire-format.md). Any change to the bytes on the
wire must bump `PROTOCOL_VERSION`.

## All commands

```bash
npm test                        # full suite
npm run test:determinism        # sim divergence check (fast)
npm run test:determinism:full   # wider sweep
npm run test:coverage           # transport/ + protocol/, 100 % thresholds
npm run typecheck
npm run lint
npx expo run:android            # build + install the dev build on a USB-connected phone
npm start                       # Metro for the dev build: scan the QR code with it
npm run bench                   # parse BTGAME_METRIC lines from attached devices via adb
npm run bench -- --file log.txt # same, from a saved logcat dump
```
