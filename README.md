# Bluetooth Games

Two Android phones play minigames over a direct Bluetooth link. There is no
internet connection, no server and no account. One phone hosts and the other
joins.

Bluetooth Classic **RFCOMM** carries the game data (~20–40 ms round trip).
BLE is only used to find the other phone. iOS is out of scope, because it
cannot do RFCOMM.

## Status (v0.1.0, wire protocol v3)

| Layer | State |
|---|---|
| `transport/` | Transport interface plus `FakeTransport`: an in-memory link with adjustable latency, jitter, loss, reordering and fragmentation. |
| `protocol/` | Done. Binary framing, handshake with a version check, reliable channel, RTT and clock sync, and a 60 Hz send loop that coalesces writes. |
| `framework/` | Done. `GameModule` (turn-based) and `RealtimeGameModule` interfaces, Q16.16 fixed point, 60 Hz tick loop, host-authoritative turn loop, realtime loop with rollback or input delay, rematch, graceful leave, FNV-1a state hashing, replay harness, metrics line. |
| `games/` | Tic-tac-toe (turn-based) and Pong (realtime, first to 7). |
| `ui/` | Demo screen: you play Pong or tic-tac-toe against a simulated second phone (see below), plus the messages shown when a match ends. Pong is drawn with Skia and runs on its own worker thread. |
| `native/` (Kotlin RFCOMM module) | **Not written yet.** |

**What this means in practice:** everything above the radio runs and is
tested on this machine against `FakeTransport`. On a phone, the app runs a
**demo**. You play Pong or tic-tac-toe as the host against a simulated second phone
that runs inside the same app, linked by `FakeTransport` with a latency
profile you choose. Everything between the two players is the real stack:
handshake, framing, reliable channel, keepalives, 60 Hz tick loop, and the
turn or rollback loop. Only the radio is fake. Two real phones cannot play each other until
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

| `@shopify/react-native-skia` | 2.14.0 |
| `react-native-reanimated` | 4.7.1 |
| `react-native-worklets` | 0.13.3 |

These are planned (see `CLAUDE.md`) but **not installed yet**: Zustand (UI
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

- The two tabs at the top pick the game.
- **Pong:** drag on the field, your paddle is the blue one at the bottom. First
  to 7 wins the round. The points shown come from confirmed ticks, so on a slow
  link they change slightly after the ball leaves the field.
- **Tic-tac-toe:** tap a cell to move. The simulated friend thinks for about
  0.7 s, then plays a random free cell.
- The **Good / Typical / Bad** chips switch the fake link's latency profile.
  Switching starts a new match. On **Bad** (150 ms, 2 % loss), a tic-tac-toe
  move takes a visible moment to be confirmed; in Pong your own paddle can trail
  by up to 50 ms, and corrected guesses about the other player are drawn as a
  quick glide of their paddle and the ball. In your half the ball is always
  drawn exactly where the sim has it.
- **Rematch** starts the next round once both sides want one (the friend
  always does). In tic-tac-toe, **Leave** sends the goodbye message, and
  **New match** starts over.
- The debug HUD at the bottom shows RTT p50 / p95 / p99 (never an average),
  jitter, queue depth now and at its peak, rollbacks, and frames sent and
  received. It updates once per second; tap it to collapse. The link is
  simulated, so these are not radio numbers.
- The same numbers go to logcat once per second as a `BTGAME_METRIC` line under
  the `BTGAME` tag, which `npm run bench` reads. Sent/received is on the HUD only.
- **Worker / JS thread** (Pong) pick where the whole match runs: session,
  netcode and sim. **JS load** blocks the JS thread for 120 ms every 400 ms. The
  HUD's last line is the wall-clock time between sim ticks; 17 ms is perfect.
  Look there, not at the RTT, to compare the two: the simulated link runs in
  virtual time, so its RTT looks fine even while the game is frozen. The same
  numbers go to logcat as `BTGAME_SIM`.

Code: `ui/DemoScreen.tsx` (tabs and chips), `ui/PongDemo.tsx`,
`ui/TicTacToeDemo.tsx`, and `ui/demo/`: `localPhones.ts` wires the two
simulated phones and paces them to the wall clock, `localPong.ts` and
`localMatch.ts` put a game on top, `pongHost.ts` is a whole Pong match that does
not know which thread it is on. Tests: `ui/__tests__/localPong.test.ts`,
`localMatch.test.ts`, `pongHost.test.ts` and `pongField.test.ts` (field to
screen and back).

### The worker thread

`ui/worker/` runs Pong on its own thread (react-native-worklets, Bundle Mode).
Tic-tac-toe still runs on the JS thread.

- Only files in `ui/worker/` may import our modules inside a worklet
  (`babel.config.js`). `ui/__tests__/workletImports.test.ts` checks that they do.
- Nothing the worker loads may import React Native or Expo. Logging goes back to
  the JS thread.
- `babel.config.js` and `metro.config.js` each hold a workaround for Worklets
  0.13, with the reason next to it. Try removing both when upgrading Worklets.
- If the bundler complains about a missing file in `.worklets`, run
  `npx expo start --clear`.

### Two phones over USB (debugging)

With two phones attached, give each command a target serial:

```bash
adb -s <serial> install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s <serial> logcat -s BTGAME:V
```

`npm run tap` plays one round of Pong on every attached phone at once and checks
that metric lines arrive (`-- --game ttt` for tic-tac-toe, `-- --thread js` and
`-- --load` to compare threads). Metro must be
running. It prints each touch as an adb command. It cannot see the ball, so it
usually loses.
Add `-- --install` to install the APK first, or `-- --serial <serial>` for one phone.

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
| `games/pong/__tests__/replay.determinism.test.ts` | Bot-vs-bot Pong rounds with a pinned hash over every tick, and two rollback engines fed late and in bursts. |
| `ui/__tests__/pong.determinism.test.ts` | Two phones playing Pong through the whole stack, per latency profile. Host, guest and a plain replay must agree on every tick. |
| `framework/__tests__/rollback.determinism.test.ts` | A realtime match with rollback, per latency profile. Host, guest and a plain replay of both players' inputs must agree on every tick. 500 ticks here, 10,000 ticks × 20 seeds in `:full`. |

The 10,000-tick acceptance match (150 ms, 2 % loss, reorder) and an 18-minute
match across the 16-bit tick wrap are in
`framework/__tests__/rollback.acceptance.test.ts`, which runs in `npm test`.

### Realtime matches: rollback and input delay

`RealtimeController` (`framework/match/realtimeController.ts`) runs games whose
state changes every tick. Both modes use one engine
(`framework/sim/rollback.ts`):

| Mode | Your input acts | The other player's newest inputs |
|---|---|---|
| `rollback` | immediately | guessed, then corrected; at most 8 ticks deep |
| `delay` | 3 ticks (50 ms) later | waited for |

If rollback reaches its 8-tick limit, both phones add the 3-tick delay until the
link has been calm for 5 s. It comes and goes one tick at a time, so the local
player neither freezes nor leaps. Past the limit the simulation waits, but frames keep
going out at 60 Hz.

Simulated 10,000-tick matches:

| Profile | `rollback` speed | `delay` speed |
|---|---|---|
| `good` | 100 % | 100 % |
| `typical` | 100 % | 97 % |
| `bad` + reorder | 99.9 % | 59 % |

`delay` slows down on `bad` because the one-way trip (50–100 ms) is longer than
the delay.

A realtime game implements `RealtimeGameModule` (`framework/gameModule.ts`): it
writes each tick into a state the framework allocated up front, so the tick loop
allocates nothing (`games/__tests__/allocation.test.ts`). It must write every
field, because that state still holds an older tick.

`realtimePairOf` in `framework/__tests__/realtimeHarness.ts` sets up two phones
with separate clocks for any realtime game. Draw your own player from `view()` and the other one from
`remoteView()`, which is 2 ticks behind and hides most corrections.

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
framework/   GameModule, fixed point, TickLoop, metrics, sim/ (PRNG, hash, replay, rollback), match/ (lifecycle, turn loop, realtime loop, messages)
games/       one folder per game, pure reducers; registry.ts lists them
ui/          App.tsx, DemoScreen.tsx + one *Demo.tsx per game + demo/ (player vs simulated phone), hud/, end-of-match messages
modules/     local Expo modules: btgame-log writes to logcat under the BTGAME tag
docs/        wire-format.md: every byte on the wire
```

Imports only go one way: **games → framework → protocol → transport**. ESLint
enforces this.

The game code is deterministic: integer math only, no `Math.random`, no wall
clock, and no iteration whose order can change. The rules, and the reasons
behind them, are in [`CLAUDE.md`](CLAUDE.md). The wire format, including the
match messages added in v2 and the realtime inputs added in v3, is in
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
npm run tap                     # play one round on every attached device
```
