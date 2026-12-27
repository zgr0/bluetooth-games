# Pong, debug HUD, and the worklet runtime

Status: approved 2026-12-26. Built in four steps; each is looked at on hardware
before the next one starts.

## Intent

Second game, first realtime one: it proves the rollback loop on a real screen.
The debug HUD comes first, so every later step can be judged by numbers.

**Not in scope:** the RFCOMM module (`native/`, protected; proposed as a diff
when we get there). Until it exists each phone plays a bot over `FakeTransport`,
so the HUD shows simulated link numbers.

## Approaches

| Choice | Picked | Why not the other |
|---|---|---|
| Game | Pong | Air hockey contacts happen mid-table on guessed input, so corrections make the puck jump. Pong's far paddle matters only when the ball is at the far end; your own hits always use real input. No circle collisions, so no square roots. |
| State | Realtime games write into preallocated state | Returning a new object from `step()` allocates every tick. |
| Thread | Session + netcode + sim together in a dedicated worklet runtime, driven by the existing 60 Hz `TickLoop` | UI-thread frame callbacks stop with the screen off, so keepalives stop and the peer hangs up after 3 s. Splitting sim from network adds a thread hop to every input. |
| logcat | Small Expo module (`modules/btgame-log`) | `console.log` lands under React Native's tag; `bench` filters on `BTGAME`. |

## Steps

1. **HUD + `BTGAME_METRIC` line** on the tic-tac-toe demo. Shows RTT
   p50/p95/p99, jitter, queue now/peak, rollbacks, frames sent/received.
   Sent/received is HUD-only: the metric line's format is frozen.
2. **Pong rules.** The `GameModule` change, `framework/fixed.ts`, the reducer,
   determinism and rollback tests. Tic-tac-toe's module does not change.
   Input is the paddle target as an absolute u16 (held state, 0 = none); the
   sim caps paddle speed. First to 7.
3. **Pong on screen.** Skia, bot opponent, sim still on the JS thread.
4. **Worklet runtime.** Move the stack over and compare the HUD before and
   after. Open risk: the existing classes may not run there unmodified. Step 3
   goes first so a threading bug cannot be mistaken for a Pong bug.

## Step 2 as built

- `RealtimeGameModule` is a second contract next to `GameModule`, told apart by
  `realtime: true`. `createState()` makes a state; `init(seed, out)` and
  `step(state, inputs, tick, out)` write into one. There is no `render` hook:
  `view()` and `remoteView()` hand the UI the state itself, to read at once.
- Pong's state is one `Int32Array`; field positions are in `PONG`.
- The field is 512 × 896 units with the host at the bottom. The guest's screen
  turns it by 180° and turns touches back: that belongs to step 3.
- Input is the finger's position in 1/128 units plus 1; 0 is "no finger".
- `games/pong/bot.ts` is the opponent for step 3 and plays in the tests now.
- Wire format and protocol version are unchanged.

## Step 3 as built

- `ui/PongDemo.tsx` steps the sim once per displayed frame on the JS thread and
  copies four numbers into Reanimated shared values; Skia draws from those, so
  React renders only when the phase or the points change.
- `RealtimeController.confirmedView()` is new: the newest state that can no
  longer change. Points on screen come from it, so a guessed point never shows.
- `ui/pong/field.ts` owns the 180° turn for the guest, drawing and touch. The
  demo only plays the host; the guest side is covered by tests.
- `ui/demo/localPhones.ts` holds the two-phone wiring both demos share.

## Step 4 as built

- Session, netcode, sim and the simulated second phone run together in one
  Worker Runtime, driven by the existing `TickLoop` over `setTimeout`. No class
  was changed to make that work: Bundle Mode loads our modules in the worker.
- `PongHost` (`ui/demo/pongHost.ts`) is the whole match behind plain ports. The
  JS thread arrangement of step 3 is kept behind a chip, to compare.
- Per tick, only two shared numbers cross threads, so nothing is allocated for
  it: the frame, packed into one 53-bit integer, and the finger. The UI thread
  copies the frame into shared values once per displayed frame.
- Status, HUD samples and log lines are messages to the JS thread, at most a few
  per second.
- New measurement, `BTGAME_SIM`: wall-clock ms between sim ticks. RTT cannot
  show the difference here, because the simulated link runs in virtual time.

Emulator, debug build, `typical` link, ms between ticks p50 / p99 / max over 5 s:

| | JS thread | Worker |
|---|---|---|
| Idle | 0 / 35 / 36 | 17 / 19 / 20 |
| JS thread blocked 120 ms every 400 ms | 0 / 153 / 157 | 17 / 19 / 34 |
| Screen off for 10 s | stopped | 17 / 19 / 20 |

A p50 of 0 means bursts: two ticks per frame at 30 fps. During the scripted match
with JS load the worker's p99 went up to 34 ms: the whole emulator was busy then.

**Open:** not measured on a phone. Android can still freeze or kill the process
in the background; that needs the foreground service of the RFCOMM step.

### Fixed after the first look on a phone

Both paddles and the ball jumped on `bad`:

- Own paddle: the netcode switched its 3-tick input delay on or off in one go,
  about every 10 s. Now it changes one tick at a time (`DELAY_RAMP`).
- Other paddle: drawn 2 ticks behind, but corrections reach 3 to 8 ticks back, so
  it leapt up to 140 units in a frame. The drawing now glides at no more than 1.5 x
  the real top speed (`glide` in `ui/pong/field.ts`); the sim is untouched.

- Ball: leapt up to 104 units at the far paddle when the guess about the other
  player's hit was wrong. The drawing now catches up at no more than twice the
  ball's speed (`glideBall`), and is exact again before the ball is back in the
  viewer's half.
- Ball after a point: went to the centre on a guessed point. It now waits at the
  edge for the point to be confirmed, so it moves together with the score.

## Step 1 plan

- `protocol/session.ts`: `SessionStats.sent` (frames handed to the transport)
  and `.received` (frames decoded). Local counters; the wire does not change.
- `ui/demo/localMatch.ts`: `onMetric` option, fed by a `MetricsReporter` on the
  host's tick loop; `matchStats()`.
- `ui/hud/hudSampler.ts`: counters → one `HudSample`, with per-second rates.
- `ui/hud/DebugHud.tsx`: draws it once per second; tap to collapse.
- `modules/btgame-log/`: `log(line)` → `Log.i("BTGAME", line)`.
- `ui/hud/logMetric.ts`: uses the module; falls back to `console.log` with one
  warning when the installed dev build predates it.
- `scripts/tap-match.mjs`: finds the cells on each attached phone and plays.
