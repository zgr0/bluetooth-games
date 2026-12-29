# Bluetooth Games

Two Android phones play minigames over a direct Bluetooth link. There is no
internet connection, no server and no account. One phone hosts and the other
joins.

Bluetooth Classic **RFCOMM** carries the game data (~20–40 ms round trip).
BLE is only used to find the other phone. iOS is out of scope, because it
cannot do RFCOMM.

## Status (v0.1.0, wire protocol v6)

**Two real phones cannot play each other yet.** The native Bluetooth module is
not there. It is written down as a proposal, with the code and a checklist for
two phones: [`docs/proposals/bluetooth-module.md`](docs/proposals/bluetooth-module.md).
Until it is applied, your friend is simulated and runs inside your own app.

| Layer | State |
|---|---|
| `transport/` | Transport interface plus `FakeTransport`: an in-memory link with adjustable latency, jitter, loss, reordering and fragmentation. `Nearby`, the interface to everything about finding a phone, plus `FakeNearby`. |
| `protocol/` | Done. Binary framing, handshake with a version check, reliable channel, RTT and clock sync, a 60 Hz send loop that coalesces writes, and the join code with its advert and QR formats. |
| `framework/` | Done. `GameModule` (turn-based) and `RealtimeGameModule` interfaces, Q16.16 fixed point, 60 Hz tick loop, host-authoritative turn loop, realtime loop with rollback or input delay, FNV-1a state hashing, replay harness, metrics line. `room/`: finding the host, lobby, best-of-N series, reconnecting. |
| `games/` | Tic-tac-toe (turn-based), Pong (realtime, first to 7), Sea Battle (turn-based, with hidden fleets), Card Match (turn-based, 4×4 or 6×6 cards), Darts (turn-based, 501 with a double to finish), Find the Face (turn-based, with secret characters) and Chess (turn-based, with or without a clock). |
| `ui/` | The app from the home screen to the rematch, in English and Turkish (see [The app](#the-app)), and a demo screen for debugging. |
| `native/` (Kotlin RFCOMM module) | **Proposed, not applied.** |

**What has been tried:** everything between the radio and the screens is tested on
this machine against `FakeTransport`. The screens have no tests of their own. They
were looked at on one Android emulator (API 37, dev build), with the simulated
friend. **Nothing has run on two phones**, and no part of the app has used a real
Bluetooth link.

Between you and the simulated friend is the real stack: join code, handshake,
framing, reliable channel, keepalives, 60 Hz tick loop, room, and the turn or
rollback loop. Only the radio, the clock and the person are fake.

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

| Package | Version | What it is for |
|---|---|---|
| `expo` | ~58.1.2 | build and native modules |
| `expo-dev-client` | ~58.0.22 | the dev build |
| `react`, `react-native` | 19.3.0, 0.88.2 | the screens |
| `@shopify/react-native-skia` | 2.14.0 | draws Pong and the dartboard |
| `react-native-reanimated` | 4.7.1 | animations on the UI thread |
| `react-native-worklets` | 0.13.3 | the worker thread the games run on |
| `zustand` | ^5.1.1 | which screen is shown, and what is on it |
| `react-native-mmkv` | ^4.3.2 | keeps the nickname, language, sound and vibration |
| `react-native-nitro-modules` | ^0.37.2 | MMKV 4 does not work without it |
| `expo-camera` | ~58.0.15 | scans the host's QR code |
| `qrcode-generator` | ^2.0.4 | makes that QR code |
| `expo-audio` | ~58.0.12 | sounds |
| `expo-haptics` | ~58.0.8 | vibration |
| `expo-localization` | ~58.0.5 | the phone's language |
| `expo-battery` | ~58.0.4 | tells whether the battery saver is on |
| `expo-status-bar` | ~58.0.6 | dark or light status bar |

`expo-camera` and `expo-audio` can also record. `app.json` switches that off, so
the app does not ask for the microphone.

Dev:

| Package | Version |
|---|---|
| `typescript` | ~6.0.3 (`strict: true`) |
| `vitest` | ^5.1.2 |
| `@vitest/coverage-v8` | ^5.1.2 |
| `eslint` | ^9.39.5 |
| `eslint-config-expo` | ^58.0.4 |
| `@types/react` | ~19.3.0 |

## Setup

```bash
git clone <repo-url> bluetooth-games
cd bluetooth-games
npm install
```

Check that the setup works:

```bash
npm test             # full suite, under 10 s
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

A dev build from before the app shell lacks the new native packages and has to be
rebuilt once. `app.json` has changed too, so generate `android/` again first:

```powershell
npx expo prebuild --platform android
npx expo run:android
```

### 2. Every time: start Metro and scan

```powershell
npm start
```

1. A QR code appears in the terminal.
2. Open **Bluetooth Games** on the phone. The dev launcher lists the servers
   it finds on the network; tap yours, or scan the terminal's QR code with
   the phone's camera.
3. The home screen loads. Saving a file reloads the app on the phone.

The phone and the PC must be on the **same Wi-Fi**, and Windows Firewall must
allow Node.js on private networks (port 8081). If the network blocks this,
for example on guest or corporate Wi-Fi, connect over USB instead:

```powershell
adb reverse tcp:8081 tcp:8081
```

Then in the dev launcher, enter `http://localhost:8081`.

**Before you stop Metro** after using `adb reverse` (`npm run tap` uses it too),
close the app and remove the tunnel:

```powershell
adb shell am force-stop com.btgames.app
adb reverse --remove tcp:8081
```

Otherwise the app keeps calling Metro through the tunnel, and adb can hang.

## The app

1. **Home:** your name, the language, sound and vibration. The language follows
   the phone until you choose one.
2. **Host a game** shows a 4-character code and a QR code. **Join a game** lists
   the games nearby, or scans the QR code.
3. **Choose a game:** as soon as the two are connected, both see all the games and
   each other's choice. When both have chosen the same game, it starts. The host
   also sets one round, best of 3 or best of 5. A note says when either phone has
   its battery saver on.
4. **Match:** draws do not count. After a round the next one starts by itself
   after 3 s. After the match: rematch, or choose another
   game.
5. **Leave** in a match goes back to choosing a game with your friend. **Leave**
   there, or while the friend cannot be reached, goes home. During a round,
   Android's back has to be pressed twice, because a slide of the thumb can be
   taken for it.

When the link drops, the app redials by itself:

| Nothing heard for | You see |
|---|---|
| 2 s | "Hold on…" over the frozen game |
| 5 s | "Reconnecting", with a Leave button. The score is kept, and a broken-off round starts again. |
| 30 s | "Couldn't reconnect": Try again or Leave |

Before each of Android's own dialogs, a page of the app says why it comes. Today
only the camera dialog is real. The app does not declare the Bluetooth
permissions yet, so with the simulated friend those pages lead straight on.

### Sea Battle

Both players hide the same five ships, 5, 4, 3, 3 and 2 squares long, on 10×10
squares. Ships may not touch, not even at the corners.

- **Placing:** the page opens with a random fleet, and **Random fleet** makes
  another one. By hand: tap a ship to pick it, tap a square to move it there, and
  tap the ship again to turn it. **Ready** is final.
- **Shooting:** one tap shoots. A hit lets you shoot again, a miss passes the
  turn. The squares around a sunk ship are known to be empty and get a small dot.
- **Winning:** whoever sinks all five ships first. Then both phones show their
  fleets and check each other's answers. Whoever cheated loses the round.

**Do not play it over a real link before `RoomConfig.entropy` has a secure
source.** With a predictable one, a modified app can work out your fleet from
the commitment your phone sends before the round.

### Card Match

Pairs of cards lie face down, on 4×4 or 6×6 squares. The two sizes are two games
in the list, so choosing the same game also means choosing the same size.

- **Turning:** tap two cards. A match is yours, and you go on. A miss stays face
  up for 1.5 s, in which neither player can tap. Then the cards turn back and it
  is your friend's turn.
- **Winning:** more pairs. As many each is a draw, which does not count.

Both phones deal the cards from the seed they agreed on, so a modified app could
show the whole board. That is accepted: the players sit next to each other, and
nothing stops a cheat from writing the cards down.

### Darts

501 with a double to finish. The players throw **one dart each**, in turn.

- **Aiming:** the crosshair goes from side to side by itself. Touch the screen
  anywhere to stop it there. It then goes up and down.
- **Throwing:** touch again. The dart lands where the crosshair was when your
  finger came down. It leaves at once and flies for 0.13 s, and then it is your
  friend's turn. Nothing else makes you wait.
- **Points:** the number of the sector, times two in the narrow outer ring and
  times three in the narrow inner one. The ring around the middle is 25, the
  bullseye 50.
- **Winning:** get from 501 to exactly zero, the last dart in a double. The
  bullseye counts as double 25. A dart that goes below zero, leaves 1, or gets to
  zero without a double is a **bust**: it does not count.

The rings have the measurements of the World Darts Federation, with the source in
`games/darts/board.ts`. Only the landing point goes over the wire. Both phones work
out the score and the flight from it, in whole numbers, so they always agree. A
modified app could always hit, which is accepted as in Card Match.

How fast the crosshair moves is `SWEEP` in `games/darts/aim.ts`. Nobody has tuned it
by hand on a phone yet.

### Find the Face

Each player secretly picks one of 24 characters, and tries to find out whom the
other has picked.

- **Picking:** tap a face, or **Pick for me**. Press and hold a face to read its
  traits. **Ready** is final. Both may pick the same one.
- **Asking:** one question each, in turn. A question is chosen from a list ("Hat?",
  "Hair: red?"), never typed, and the friend's phone answers it by itself.
- **Flipping:** tap a face to flip it down, and again to flip it up. **Undo** takes
  back one flip after another. The app never flips one for you, and your friend does
  not see it.
- **Guessing:** instead of a question. Right wins the round, wrong loses it.

Before the first question each phone commits to its character. After the round it
shows it, and the other phone checks every answer against it. So nobody can switch
or lie without losing the round.

**The same warning as for Sea Battle holds, only more so.** Without a secure
`RoomConfig.entropy` a modified app has just 24 characters to try.

The characters and what can be asked are data, in `games/findface/cast.json`, with
texts in both languages. `games/findface/__tests__/cast.test.ts` checks that no two
characters are the same and that no question has fewer than two of them on either side.

- **Pictures:** there are none yet, so every face is a placeholder: hair colour at
  the top, clothes colour at the bottom, emoji for the rest. Android 7 cannot draw
  the beard and the scarf. To add a picture, put the file into `assets/characters/`
  under its name in `cast.json`. That takes no code; see the README there.
- **Traits:** changing one changes the rules, and phones with different traits would
  take honest answers for lies. A test fails until the game's `version` is raised too.

### Chess

With no clock, or with 10 minutes for each player. The two are two games in the
list, so choosing the same game also means choosing the same clock. Who plays White
is drawn anew in every round.

- **Moving:** tap a piece, then one of the marked squares. To castle, move the king
  two squares. A pawn that reaches the last rank asks what it should become.
- **Draw:** **Offer a draw** at any time, once between two moves. The friend accepts
  or declines, and to move is to decline. The app itself calls a draw for stalemate,
  too few pieces, the third time in the same position, and 50 moves without a capture
  or a pawn move. A draw does not count, as in every game.
- **Resign:** at any time. It asks once more.
- **Clock:** whoever runs out of time loses the round, or gets a draw if the friend
  has only a king left.
- **Share:** hands the moves to another app as PGN, which other chess programs read.

There is no computer opponent. The simulated friend plays any legal move.

The rules are in `games/chess/rules.ts` and know nothing of phones. `chess.ts` adds
what two people settle between them. All of it, the end of the time too, is an input
that the host commits like a move, so it needed no change to the wire format.

**A lost link starts the round again**, as in every game. In a long game of chess that
hurts more than elsewhere.

### The simulated friend

It is called Robot, and it has a whole phone of its own inside your app: its own
radio (`FakeNearby`), room and tick loop, on the `typical` latency profile.

- **You host:** it joins after a few seconds.
- **You join:** it hosts, so tap Robot in the list. The rounds are then its
  choice: always best of 3.
- **Choosing a game:** it agrees to yours after 1.5 s. If you take longer than 4 s
  it chooses first: tic-tac-toe, then Pong, then Sea Battle, then Card Match in
  both sizes, then Darts, then Find the Face, then Chess
  without and with a clock, and so on in turn. Nothing starts until you agree too.
- It always wants the next round and a rematch, and it never leaves first.
- It has no screen, so there is no QR code of its to scan.

**Cut link**, at the top right while choosing and in a match, takes the radio link
away. Press it again to give it back. That is how to see the three stages above.
In a dev build the round tools button can lie over it: drag that away.

`ui/shell/world.ts` is the one place that says the friend is simulated. Switching
`SIMULATED` off there does not make the friend real: that takes the code in the
proposal.

### The demo screen

For debugging: it shows the link's numbers and lets you choose the latency.
**Press and hold the title on the home screen** to open it. Android's back
closes it. It has its own simulated phone, without a lobby, and is in English
only.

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

`ui/worker/` runs the games on threads of their own (react-native-worklets, Bundle
Mode). One is for the app: the search for the friend, the room and its matches.
It lives as long as the app does, so the keepalives do not wait for a busy
screen. The other is for the Pong demo. The tic-tac-toe demo runs on the JS thread.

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

The two phones do not play each other yet: each has its own simulated friend.

`npm run tap` opens the demo on every attached phone at once, plays one round of
Pong and checks that metric lines arrive (`-- --game ttt` for tic-tac-toe,
`-- --thread js` and `-- --load` to compare threads). Metro must be
running. It prints each touch as an adb command. It cannot see the ball, so it
usually loses. Before every touch it checks that the app is in front, and stops
if it is not. It has been tried on the emulator with both games, not on a phone.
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
| `games/seabattle/__tests__/replay.determinism.test.ts` | Recorded Sea Battle matches with pinned final hashes, and 100 random ones full of inputs the rules must ignore (2,000 in `:full`). |
| `ui/__tests__/seaBattle.determinism.test.ts` | Whole Sea Battle matches over `FakeTransport`, per latency profile and with reordering: both phones agree, and the log replays to the same state. Also every way to cheat, from either side. |
| `games/memory/__tests__/replay.determinism.test.ts` | Recorded Card Match rounds with pinned final hashes, and 125 random ones full of inputs the rules must ignore, most of all while a miss is showing (2,500 in `:full`). |
| `ui/__tests__/memory.determinism.test.ts` | Whole Card Match matches in both sizes over `FakeTransport`, per latency profile and with reordering: both phones deal the same cards and agree throughout, and the log replays to the same state. Also that nobody gets a tap in while a miss is showing. |
| `games/darts/__tests__/replay.determinism.test.ts` | Recorded darts rounds with pinned final hashes, one with busts and inputs the rules must ignore, and 100 random ones (2,000 in `:full`). |
| `ui/__tests__/darts.determinism.test.ts` | Whole darts matches over `FakeTransport`, per latency profile and with reordering: both phones show the same flight and the same score for every dart, and the log replays to the same state. Also that the thrower's own dart is there at once, whatever the link is like. |
| `games/findface/__tests__/replay.determinism.test.ts` | Recorded Find the Face rounds with pinned final hashes, one full of inputs the rules must ignore, and 100 random ones |
| `ui/__tests__/findFace.determinism.test.ts` | Whole Find the Face matches over `FakeTransport`, per latency profile and with reordering: both phones agree, and the log replays to the same state. Six ways to cheat, from either side |
| `games/chess/__tests__/replay.determinism.test.ts` | The chess rules alone: recorded games with pinned final hashes, and random ones. |
| `games/chess/__tests__/perft*.determinism.test.ts` | Only in `:full`: how many positions there are after five moves from six known ones, against the published counts. Depths 1 to 4 are in `npm test`. |
| `games/chess/__tests__/rounds.determinism.test.ts` | Recorded chess rounds with pinned final hashes: colours, draw offers, resigning, the clock, and inputs the rules must ignore. Also 12 random ones (300 in `:full`). |
| `ui/__tests__/chess.determinism.test.ts` | Whole chess matches with and without a clock over `FakeTransport`, per latency profile and with reordering: both phones agree after every move, and the log replays to the same state. Also resigning out of turn and draw offers. |
| `ui/__tests__/chessClock.determinism.test.ts` | The end of the time over `FakeTransport`, per latency profile and with reordering: it is one input of the host's, at the exact tick, and a guest's move that comes too late for it is taken back. |
| `framework/__tests__/deadline.determinism.test.ts` | A turn-based game in which something happens at a tick of its own, without a move. Both phones get there by themselves and agree at the next move. |
| `ui/__tests__/pong.determinism.test.ts` | Two phones playing Pong through the whole stack, per latency profile. Host, guest and a plain replay must agree on every tick. |
| `framework/__tests__/rollback.determinism.test.ts` | A realtime match with rollback, per latency profile. Host, guest and a plain replay of both players' inputs must agree on every tick. 500 ticks here, 10,000 ticks × 20 seeds in `:full`. |

The 10,000-tick acceptance match (150 ms, 2 % loss, reorder) and an 18-minute
match across the 16-bit tick wrap are in
`framework/__tests__/rollback.acceptance.test.ts`, which runs in `npm test`.

### Rooms and the shell

These are not part of the determinism suite, but run in `npm test`:

| File | What it simulates |
|---|---|
| `framework/__tests__/private.determinism.test.ts` | Whole matches of a game with secrets, per latency profile and with reordering. Both phones agree, and the recorded input log replays to the same state. |
| `framework/__tests__/private.test.ts` | Cheating in such a game: tampered reveals, lying answers, copied digests, no reveal at all. Also that no secret is on the wire early, and that a link cut mid-commitment leaves nothing behind. |
| `framework/__tests__/room.test.ts` | Two rooms over `FakeTransport`: lobby, matches, series, rematch, leaving, and strangers who call. |
| `framework/__tests__/roomReconnect.test.ts` | The link drops in the lobby, in a round, between rounds and at the end of a series. Both phones must go on with the same score. |
| `framework/__tests__/joinFlow.test.ts` | From the code to the right host, among phones with the same name and phones that do not answer. |
| `ui/__tests__/shellHost.test.ts`, `screenFor.test.ts` | The app without its screens, played against the simulated friend. |
| `ui/__tests__/shellSoak.test.ts` | Two apps whose players tap at random, while the link drops and strangers call. Both must agree once they are connected, and leave nothing running behind. |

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
transport/   byte-stream link (Transport), finding phones (Nearby), and a fake of each in fake/
protocol/    framing, binary codec, handshake, reliable channel, RTT/clock sync, ProtocolSession, join ticket
framework/   GameModule, fixed point, TickLoop, metrics
  sim/         PRNG, hash, replay, rollback
  match/       one match: lifecycle, turn loop, realtime loop, messages
  room/        the link to the friend: joining, lobby, series, reconnecting
games/       one folder per game, pure reducers; registry.ts lists them
ui/          App.tsx picks the screen
  shell/       ShellHost, the store, the simulated friend
  screens/     one file per screen, and what lies over them
  games/       the boards
  worker/      the shell and the Pong demo on their own threads
  i18n/        every text, in English and Turkish
  permissions/ settings/ feedback/   what to ask Android, what is saved, sounds and vibration
  demo/ hud/ pong/                   the demo's matches, the debug numbers, drawing Pong
modules/     local Expo modules: btgame-log writes to logcat under the BTGAME tag
scripts/     bench, tap, and the script that makes the sounds
docs/        wire-format.md: every byte on the wire; proposals/; superpowers/: designs and plans
```

A `Room` (`framework/room/`) is the link to one friend. It outlives single
sessions and matches: it holds the lobby and the score, opens each match, and
redials when the link drops. `ShellHost` (`ui/shell/`) puts the search for the
friend and the room behind plain commands and views, so it does not know which
thread it is on or whether the radio is real. The screens only send commands and
draw views. The store (Zustand) stands between the two and decides which screen
is shown.

Imports only go one way: **games → framework → protocol → transport**. ESLint
enforces this. A room gets its games passed in.

The game code is deterministic: integer math only, no `Math.random`, no wall
clock, and no iteration whose order can change. The rules, and the reasons
behind them, are in [`CLAUDE.md`](CLAUDE.md). The wire format, including the
match messages added in v2, the realtime inputs added in v3, the lobby
messages added in v4 and the choice of both players added in v6, is in [`docs/wire-format.md`](docs/wire-format.md). Any change to the bytes on the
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
npm run tap                     # play one round of the demo on every attached device
```
