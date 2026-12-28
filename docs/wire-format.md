# Wire format

Protocol version: **6**

Any change to what the encoder writes must bump `PROTOCOL_VERSION`
(`protocol/constants.ts`) and update this file in the same commit
(CLAUDE.md → Protocol). Peers on different versions refuse each other during
the handshake with a clear reason; they never half-connect.

Source of truth: `protocol/codec.ts` (encoders/decoder), `protocol/framing.ts`
(stream framing), `protocol/handshake.ts`, `protocol/reliable.ts`,
`protocol/clockSync.ts`, `protocol/session.ts`. The byte layouts below are
pinned by `protocol/__tests__/codec.test.ts`.

## Conventions

- **Big-endian** for every multi-byte field. Never mixed.
- All realtime frames are binary and **≤ 99 bytes** on the wire (length byte
  included). No JSON anywhere on the wire — handshake and framework messages
  are binary too.
- `seq` and `tick` are u16 and wrap. Compare with wrapping arithmetic
  (`protocol/wrap.ts`: `seqNewer`, `seqDiff`), never `<`/`>`. A full tick
  number is recovered with `unwrapTick(wire16, localTick)` (nearest value).
- Timestamps (`t0`, `t1`, `t2`) are u32 milliseconds of the *sender's* clock
  and wrap; differences use `u32Diff`.

## Framing

RFCOMM is a byte stream: one frame may arrive split across reads, several
frames may arrive in one read. Every frame is prefixed with its length:

```
offset  size  field
0       1     len    bytes after this one, 5..98
1       1     type
2       2     seq    per-sender frame counter, +1 every frame
4       2     tick   sender's tick, low 16 bits
6       n     body   0..93 bytes, layout per type
```

Overhead is 6 bytes, so a body is at most 93 bytes and a frame at most 99.
A `len` outside 5..98 means the stream is desynced; there is no resync
marker, so the receiver drops the connection (`protocol_error`).

## Packet types

| id   | type      | body                                                               | body size | frame size | sent by |
|------|-----------|--------------------------------------------------------------------|-----------|------------|---------|
| 0x01 | HELLO     | `'B'` `'T'` · version u8 · roleIntent u8 · nonce u32               | 8         | 14         | both    |
| 0x02 | WELCOME   | seed u32                                                           | 4         | 10         | host    |
| 0x03 | READY     | seed u32                                                           | 4         | 10         | guest   |
| 0x04 | REJECT    | reason u8 · senderVersion u8                                       | 2         | 8          | both    |
| 0x10 | KEEPALIVE | —                                                                  | 0         | 6          | both    |
| 0x11 | PING      | t0 u32                                                             | 4         | 10         | both    |
| 0x12 | PONG      | t0 u32 (echo) · t1 u32 · t2 u32                                    | 12        | 18         | both    |
| 0x13 | ACK       | ackId u16 · ackBits u16                                            | 4         | 10         | both    |
| 0x20 | RELIABLE  | msgId u16 · data (0..91)                                           | 2..93     | 8..99      | both    |
| 0x30 | GAME      | opaque (0..93) — layout owned by framework/ (Realtime inputs below)| 0..93     | 6..99      | both    |

Fixed-size types must have exactly their body size; anything else is
`bad_body`. Unknown types are `unknown_type`. The decoder never throws.

`roleIntent`: 0 = any, 1 = host, 2 = guest. Values > 2 are refused (`not_a_peer`).

`reason` (REJECT): 1 = VERSION, 2 = ROLE_CONFLICT, 3 = SEED_MISMATCH.
Unknown reasons are surfaced as `{ kind: 'rejected', reason }`.

### Frozen forever

So that any future version can still read a peer's version and refuse
cleanly, these bytes of a HELLO frame must never change meaning:

```
offset  0    1     2..3  4..5  6    7    8
        len  0x01  seq   tick  'B'  'T'  version
```

A HELLO whose version differs from ours is decoded only this far — the rest of
its body may be any length — and is answered with REJECT(VERSION).

Two more constraints follow from framing and are equally permanent: every
future frame (HELLO above all) must keep the 1-byte length prefix with
`len` in 5..98, or a v1 reader treats it as stream desync and drops the link
with `protocol_error` before it ever sees the version.

## Handshake

Starts when the transport reports `connected`. Each side sends at most one
frame per pump, so messages below are always separate frames.

```
A (intent host)                         B (intent guest)
  HELLO(v6, host, nonceA)  ───────►
                           ◄───────  HELLO(v6, guest, nonceB)
  [roles settled: A host]                [roles settled: B guest]
  WELCOME(seed)            ───────►
                           ◄───────  READY(seed)          B established
  A established
```

1. **Version** is checked first. Mismatch → send REJECT(VERSION, ourVersion),
   fail `version_mismatch { localVersion, remoteVersion }`, hang up once the
   REJECT write completes (or after 500 ms). Both sides detect it
   independently from each other's HELLO; a REJECT received alone gives the
   same failure.
2. **Bad magic** or any undecodable frame before establishment → `not_a_peer`.
3. **Roles**: host+guest as stated; `any` takes the complement; any+any → the
   larger nonce hosts; equal nonces → both draw a new nonce and resend HELLO.
   host+host or guest+guest → REJECT(ROLE_CONFLICT).
4. **Seed** = `mixSeed(hostNonce, guestNonce)` (`protocol/handshake.ts`), never
   0 (xorshift32 has a fixed point at 0). The host sends it in WELCOME; the
   guest checks it against its own computation and echoes it in READY.
   Disagreement → REJECT(SEED_MISMATCH).
5. **Retransmission**: HELLO every 250 ms until roles settle (the guest keeps
   sending HELLO until WELCOME). The host resends WELCOME every 250 ms until
   READY, and answers any later HELLO with its own HELLO (the guest may never
   have heard it). The guest answers *every* WELCOME with READY. 5 s without
   establishing → `handshake_timeout`.

Before a side is established it drops (and counts) PING, PONG, ACK, RELIABLE
and GAME frames. KEEPALIVE frames flow from the first pump.

## One frame per pump

`ProtocolSession.pump(tick)` is called at a fixed 60 Hz by the framework and
emits exactly one frame every call — KEEPALIVE when there is nothing else.
Idle keepalives are mandatory: Android drops an idle Bluetooth link into
sniff mode and the next packet arrives 100 ms+ late. Priority per pump:

```
handshake (REJECT > READY > HELLO echo > HELLO/WELCOME) > PONG > ACK
  > due RELIABLE > due PING > GAME > KEEPALIVE
```

A pump spent on PING/PONG/ACK/RELIABLE displaces that tick's GAME payload.
Steady state that is 4 PING + 4 PONG per second per side (~13 % of pumps);
which is why every realtime payload repeats all unacknowledged inputs.
During the guest's ~0.5 s sync burst right after connecting, the guest sends
PINGs and the host PONGs on every pump, so neither sends GAME — the burst
belongs in the lobby, not mid-match.

`pump` must keep being called after the session fails: a failing session
hangs up from there if its REJECT write has not completed within 500 ms
(`close()` hangs up immediately).

The send queue under `pump` coalesces (`protocol/sendQueue.ts`): if a write
is still in flight, the newest frame replaces the waiting one. Depth ≤ 1,
always. One refinement: a waiting control frame (handshake, PING, PONG, ACK,
RELIABLE) is never overwritten by GAME or KEEPALIVE — the newcomer is dropped
instead — so control traffic survives a link slower than one write per pump.
Nothing that must arrive relies on the queue — see below.

## Sequence numbers and loss

`seq` increments on every frame. The receiver counts gaps as `lost`; that
includes frames the sender's own queue coalesced away (compare with the
sender's `queueReplaced`/`queueDropped`) and overcounts if the link reorders.

GAME frames older than the newest GAME already delivered are dropped as
stale. Because `seq` advances on every frame (KEEPALIVE included), that
reference is forgotten once the peer's `seq` is more than 0x4000 past it —
otherwise, after ~9 minutes without GAME traffic, half-space wraparound would
make every new GAME frame look old. GAME data is never retransmitted.

## Reliable channel (RELIABLE + ACK)

For small control messages (lobby, round events), ≤ 91 bytes each.

- Own u16 `msgId`, independent of `seq`; wraps.
- At most 16 messages outstanding; more → `window_full`.
- Receiver delivers strictly in `msgId` order, drops duplicates, buffers
  out-of-order arrivals within the window, and owes an ACK after every
  RELIABLE frame (duplicates included — the previous ACK may have been lost).
- `ACK.ackId` = last `msgId` delivered in order (0xFFFF before the first);
  `ACK.ackBits` bit *i* set ⇔ `ackId + 2 + i` has been received (buffered).
- An ACK for a `msgId` beyond the last one sent is ignored.
- Sender resends the oldest unACKed message when due. RTO = 250 ms before
  any RTT sample, then `clamp(rtt_p95 + 34 ms, 60, 1000)`; doubles per
  attempt, each interval capped at 2 s; after 8 attempts the session fails
  with `peer_unresponsive` (~12 s worst case).

## RTT and clock sync (PING / PONG)

```
t0  PING sent        (sender clock)
t1  PING received    (responder clock)
t2  PONG sent        (responder clock)
t3  PONG received    (sender clock)

rtt = (t3 − t0) − (t2 − t1)
```

- **RTT** feeds `RttEstimator`: last 256 samples, nearest-rank p50/p95/p99,
  plus RFC 3550-style smoothed |ΔRTT| as `jitter`. No mean RTT is computed
  anywhere — p99 is what ruins a match.
- **Clock offset** θ = responder clock − sender clock. Each exchange bounds
  θ from both sides: `a = t1 − t0 = θ + outbound`, `b = t2 − t3 = θ − return`.
  Assuming the radio's delay floor is equal both ways, θ ≈ (min a + max b)/2
  over the last 32 exchanges. This uses the fastest outbound leg and the
  fastest return leg even when they came from different exchanges. Under the
  `bad` profile (150 ± 50 ms, 2 % loss) it lands within 5 ms of the truth
  (2000-seed simulation; tests assert ≤ 8 ms, half a tick).
  A per-direction difference in *base* delay biases θ by half that
  difference; no round-trip method can observe it.
- **Cadence**: the guest bursts a PING every pump until it has 32 samples
  (~0.6 s), then pings every 250 ms to track drift. The host is the time
  authority and pings every 250 ms for its own RTT metric only.
- Ticks: `ClockSync.tickAt(localMs, epochHostMs) = floor((hostNow − epoch) × 60 / 1000)`.

## Framework messages (RELIABLE payload)

Version 2 puts the framework's match protocol on the wire. These messages
travel as the `data` of RELIABLE frames (ordered, ACKed, ≤ 91 bytes) and are
encoded/decoded by `framework/match/messages.ts`, pinned by
`framework/__tests__/messages.test.ts`. The protocol layer treats them as
opaque bytes. Byte 0 is the message type; big-endian as everywhere else. A first
byte of 0x40 or higher is a lobby message (next section); anything lower goes to
the running match. Without one it is the rest of a match that is over, and is
ignored (for the one exception see Decided series below).

Since version 4 a session outlives its matches: they come and go in a room
(Lobby messages). The host opens each with MATCH_OPEN, and sends MATCH_START for
round 0 once the guest has answered MATCH_READY. Every match counts its rounds
from 0 again.

| id   | type        | body after the type byte                                  | total | sent by |
|------|-------------|-----------------------------------------------------------|-------|---------|
| 0x01 | MATCH_START | gameId u8 · gameVersion u8 · round u8 · seed u32 · startAt u32 | 12 | host    |
| 0x02 | MOVE_REQ    | round u8 · input u16                                      | 4     | guest   |
| 0x03 | COMMIT      | round u8 · tick u32 · player u8 · input u16 · hashAfter u32 | 13  | host    |
| 0x04 | MOVE_NACK   | round u8                                                  | 2     | host    |
| 0x05 | REMATCH_REQ | round u8 (the round that just ended)                      | 2     | both    |
| 0x06 | BYE         | reason u8: 0 = leave, 1 = game_mismatch, 2 = desync       | 2     | both    |
| 0x07 | COMMITMENT  | round u8 · digest 32 bytes                                | 34    | both    |
| 0x08 | REVEAL      | round u8 · nonce 16 bytes · secret 1..73 bytes            | 19..91 | both   |

A message is a `bad_message` if its type is unknown, its length differs from the
table, or a field is out of range: COMMIT `player` > 1, BYE `reason` > 2,
MATCH_START `seed` = 0 (xorshift32 is stuck at 0). So is a message sent by the
wrong role (e.g. a COMMIT reaching the host) or a MATCH_START for a round out of
sequence. The receiver does not guess. It ends the match and with it the whole
room: it sends ROOM_BYE, not a match BYE, and hangs up.

- **Host is authoritative** (turn-based games). Only the host runs `step()` on a move first. It
  sends COMMIT for every accepted move — its own and the guest's — and
  MOVE_NACK for a guest move its `step()` ignored.
- `round` (u8, wraps) tags every in-match message; anything for another round
  is stale and ignored.
- `seed` belongs to the round of this match; see Seeds. The guest derives it
  independently and refuses a MATCH_START that disagrees (BYE desync).
- `gameId`/`gameVersion` must equal the guest's module, else BYE
  game_mismatch. A guest that cannot play the game at all has said so before, in
  its answer to MATCH_OPEN. A rules change bumps `gameVersion`, not the protocol
  version.
- `startAt` is the host's clock (u32 ms, wraps) at tick 0 of a realtime round;
  see Realtime inputs. Turn-based games send 0 and ignore it.
- MOVE_REQ, COMMIT and MOVE_NACK belong to turn-based games only. In a
  realtime round they are a `bad_message`. COMMITMENT and REVEAL belong to games
  with secrets only (next section); in any other game they are a `bad_message`.
- `tick` is the host's round tick of the commit; `input` the GameModule
  input code (0 = none); `player` 0 = host, 1 = guest. Commit ticks strictly
  increase within a round (two moves landing in one tick go out on
  consecutive ticks), so the commit sequence is also a valid replay log; a
  COMMIT whose tick does not advance is a `bad_message`.
- `hashAfter` = FNV-1a 32 over `GameModule.serialize()` of the state after
  the commit. The guest applies the same input at the same tick and compares;
  a mismatch (or the guest's `step()` ignoring the input) is a desync: BYE
  desync and end. Divergence is detected at the first move, not seen later.
- Between two commits a game may let a deadline pass, e.g. two cards turn back at
  a tick that is in its state. Nothing is sent for it: each phone does it by its
  own round tick, and `step()` at the next COMMIT's `tick` does it first if the
  phone was not there yet (`GameModule.step`).
- **Next round**: either side sends REMATCH_REQ after a terminal state: 3 s after
  the round, or as soon as the player asks for it. In a realtime round it can
  arrive before the receiver has finished that same round, and must then be
  remembered. When the host has both, it sends MATCH_START with `round + 1`. The
  round that decides the series has no next one: another series starts with
  SERIES_REMATCH and a new match.
- **BYE** ends the match, not the session. Both phones go back to the lobby and go
  on pumping; nobody hangs up. The sender takes the match as closed once the BYE is
  ACKed (or after 30 ticks), the receiver a few ticks after it came, and neither
  sends anything for this match afterwards, apart from the empty GAME payload
  described under Realtime inputs. To hang up there is ROOM_BYE. A peer
  that just vanishes is reported as a session failure instead.

### Secrets

Since version 5 a turn-based game can have a secret per player
(`PrivateGameModule`, `framework/match/secretRound.ts`). Its bytes are the game's
business, at most 73 of them. They are on the wire once, in the REVEAL.

```
digest = SHA-256(secret bytes ‖ nonce)        nonce: 16 random bytes, new for every round
```

1. **Commit.** After MATCH_START each phone sends COMMITMENT as soon as its player
   has chosen. A phone neither sends nor accepts a move before it has both digests.
   The receiver refuses a second COMMITMENT for a round, and one that equals its
   own: whoever copies a digest could copy the REVEAL as well.
2. **Play.** Only questions and answers are played, as inputs of MOVE_REQ and COMMIT:
   0x0001..0x7fff is a question, 0x8000 + value the answer to the open one. The
   asked phone answers by itself. `hashAfter` covers all questions and answers, but
   no secret. A guest refuses a COMMIT in its name that is not the MOVE_REQ it has
   open.
3. **Reveal.** Once the terminal state is committed, both send REVEAL. Each phone
   checks the digest, whether the rules allow the secret, and every answer its owner
   gave. If anything does not fit, the round ends as `cheated` instead of the game's
   own result, and the other player gets the point; if both cheated, nobody does.
   The phones do not tell each other the verdict. No REVEAL counts as cheating too,
   but only 1200 ticks (20 s) after the peer has ACKed everything it was sent. By then
   an honest peer's REVEAL has arrived or its session has failed.

What this section calls refused is a `bad_message`, and so are a move before both
digests are there and a REVEAL before the terminal state. A MOVE_REQ that arrives
after it lost the race and is ignored. So is a REVEAL that comes after the timeout.

A session that dies takes the round with it, digests included, and so does a BYE,
also during the reveal: nobody gets the point. The next round starts with new nonces.

### Seeds

Every round has a seed of its own. It comes from the seed the handshake agreed
on, by way of the match:

```
matchSeed = seedForRound(handshakeSeed XOR 0x5bd1e995, matchNo)
seed      = seedForRound(matchSeed, round)

seedForRound(base, n):                  n is a u8
  z = base XOR ((n + 1) * 0x9e3779b9)
  z = (z XOR (z >> 16)) * 0x85ebca6b
  z = (z XOR (z >> 13)) * 0xc2b2ae35
  z = z XOR (z >> 16)
  return z, or 1 if z is 0
```

All values are u32: a product keeps its low 32 bits, and `>>` shifts zeros in.
`matchNo` is the one in MATCH_OPEN. The XOR keeps the seed of a match apart from
the round seeds of the handshake seed. A reconnect brings a new handshake, so new
seeds for the matches after it.

Code: `framework/sim/seed.ts` and `matchSeed` in `framework/room/matchPort.ts`.
Test vectors, pinned by `framework/__tests__/matchPort.test.ts`:

| handshakeSeed | matchNo | matchSeed    | seed, round 0 | seed, round 1 |
|---------------|---------|--------------|---------------|---------------|
| `0xdeadbeef`  | 1       | `0x9fddff7a` | `0x6b6bd82a`  | `0x3796b2e3`  |
| `0xdeadbeef`  | 255     | `0x1f798406` | `0xad8c06cc`  | `0xaac721e5`  |
| `0x00000001`  | 1       | `0x89bc4c7f` | `0x16f5df36`  | `0x7bd7a62a`  |

## Lobby messages (RELIABLE payload)

Version 4 adds the lobby: who the two players are, which game they play and the
best-of-N series. The messages share the reliable channel with the framework
messages above and are encoded/decoded by `framework/room/roomMessages.ts`,
pinned by `framework/__tests__/roomMessages.test.ts`.

| id   | type           | body after the type byte                                                                 | total  | sent by |
|------|----------------|------------------------------------------------------------------------------------------|--------|---------|
| 0x40 | ROOM_HELLO     | code 4 ASCII · clientId u32 · flags u8 (bit 0: power saver) · nickLen u8 · nick UTF-8 0..24 | 11..35 | both    |
| 0x41 | ROOM_REFUSE    | reason u8: 1 = wrong_code, 2 = busy, 3 = game_mismatch                                    | 2      | both    |
| 0x42 | ROOM_STATUS    | flags u8 (bit 0: power saver)                                                             | 2      | both    |
| 0x43 | GAME_PICK      | gameId u8 (0: none yet) · bestOf u8                                                       | 3      | host    |
| 0x44 | MATCH_OPEN     | matchNo u8 · gameId u8 · gameVersion u8 · bestOf u8 · winsHost u8 · winsGuest u8          | 7      | host    |
| 0x45 | MATCH_READY    | matchNo u8                                                                                | 2      | guest   |
| 0x46 | SERIES_REMATCH | matchNo u8                                                                                | 2      | both    |
| 0x47 | ROOM_BYE       | —                                                                                         | 1      | both    |
| 0x48 | GAME_CHOICE    | gameId u8                                                                                 | 2      | guest   |

A lobby message is refused if its type is unknown, its length differs from the
table, or a field is out of range: unknown flag bits, `bestOf` not 1, 3 or 5, a
GAME_CHOICE of game 0, a reason outside 1..3, `nickLen` over 24, a code outside the join code alphabet
(see Advertisement and QR code), or win counts that `bestOf` cannot produce
(more than the 1, 2 or 3 wins that decide a best of 1, 3 or 5, or both sides at
that number).

A refused message ends the room as `bad_message`, and so does one the sender's
role may never send: GAME_PICK, MATCH_OPEN or ROOM_REFUSE (wrong_code, busy)
from the guest, GAME_CHOICE, MATCH_READY or ROOM_REFUSE (game_mismatch) from the
host. The
receiver answers with ROOM_BYE. A legal message that comes too late is ignored.

Until the host has accepted a hello, the caller may be any phone in range. An
invalid message or a ROOM_BYE from it does not end the host's room: the host
drops the connection without an answer and listens again. It does the same if no
valid ROOM_HELLO has come 300 ticks (5 s) after the session was established. A
guest whose hello is not answered within that time hangs up and ends its room, or
dials again if it was in the lobby before (see Reconnecting).

- **Hello.** The guest sends ROOM_HELLO once the session is established. The
  host checks it and answers with its own ROOM_HELLO, or with ROOM_REFUSE.
- **clientId** identifies the sending phone, not a connection. It stays the same
  when that phone connects again, so the host can tell its friend coming back
  from a stranger with the same code.
- **Choosing the game.** In the lobby each phone says which game its player wants:
  the host in GAME_PICK, together with the rounds, which only the host sets, and the
  guest in GAME_CHOICE. Both may change their mind. As soon as the host knows both
  choices and they are the same game, it sends MATCH_OPEN for it and changes
  nothing more until the answer is there. There is no other way to start a match
  from the lobby.
- **A choice counts for one match.** The guest forgets both choices when it receives
  a MATCH_OPEN. The host forgets both when the answer to it arrives, MATCH_READY or
  ROOM_REFUSE(game_mismatch). The channel is ordered, so both forget the same ones,
  whatever crossed on the way. A host that has gone back to the lobby since it
  announced the match forgets the guest's choice only, and announces no other match
  before that answer. A GAME_CHOICE may arrive while the host is still in a match,
  right behind the guest's match BYE, and counts for the next one.
- **matchNo** numbers the matches of a room. It wraps from 255 to 0 and is only
  ever compared for equality. MATCH_READY repeats the number of the MATCH_OPEN it
  answers. SERIES_REMATCH names the match that has just been finished, not the
  one it asks for.
- **Game mismatch.** ROOM_REFUSE(game_mismatch) is the guest's answer to a
  MATCH_OPEN it cannot play.
- **Decided series.** A MATCH_OPEN whose wins already decide the series means
  "show the result": no match is opened and no MATCH_READY is sent. Its matchNo
  is the one SERIES_REMATCH names afterwards. As there is no match to leave, a
  phone that goes back to the lobby sends a match BYE(leave) all the same, and
  the other one follows it there. A host that has already announced the rematch
  ignores that BYE, because the guest will find MATCH_OPEN and answer it.
- **ROOM_BYE** ends the room and the session. The sender hangs up once it is ACKed
  (or after 30 ticks); the receiver keeps pumping a few ticks so that the ACK goes
  out, then hangs up. Neither dials again. After ROOM_REFUSE (wrong_code, busy) both
  hang up the same way, but the host goes on listening.
- **Nickname.** At most 24 bytes of UTF-8. The sender cleans it in this order:
  remove control characters (below U+0020, and U+007F); remove leading and
  trailing whitespace, meaning everything JavaScript's `trim()` removes (Unicode
  spaces, line separators and U+FEFF included); cut between code points at the
  first one that does not fit; remove trailing whitespace and U+200D (zero-width
  joiner) left at the end. The receiver does not refuse a nickname: it drops a
  leading byte order mark, reads invalid UTF-8 as U+FFFD, and cleans the result
  the same way.

### Reconnecting

When the link drops after the lobby was reached, the guest dials again and the
host listens again. Every reconnect is a new session with a new handshake and a
new seed, and nothing from the old session is sent again. The guest says hello
as before. The host answers

- ROOM_REFUSE(wrong_code) to another code,
- ROOM_REFUSE(busy) to the right code with a clientId that is not its friend's,
- its own ROOM_HELLO to its friend, followed by exactly one message that says
  where both phones are:
  - GAME_PICK: in the lobby. A guest that still shows a match or a result goes to
    the lobby too. The host has forgotten the guest's choice by then, so a guest
    that has one answers with GAME_CHOICE.
  - MATCH_OPEN with the next matchNo: in a match, with the host's score. The
    interrupted round starts over in a new match. A match that was announced but
    not answered is announced again like this. If the wins decide the series, both
    show the result (see Decided series).

The host's word counts even if the guest saw something else last. SERIES_REMATCH
messages from before the reconnect are void. Whatever else a caller does before
its hello is accepted, a version mismatch included, only costs it the connection.

## Realtime inputs (GAME payload)

Realtime games do not use MOVE_REQ/COMMIT. Both phones simulate every tick
from the same two input streams, guess the peer's newest inputs, and roll back
when a guess was wrong (`framework/sim/rollback.ts`). Each phone sends one GAME
payload per tick, encoded by `framework/match/inputPacket.ts` and pinned by
`framework/__tests__/inputPacket.test.ts`:

```
offset  size  field
0       1     round      u8, as in MATCH_START; other rounds are ignored
1       1     flags      bit 0: wantsDelay · bit 1: hash fields valid
2       2     simTick    next tick the sender will simulate
4       1     advantage  i8, ticks the sender is ahead of us (clamped)
5       2     need       first of OUR ticks the sender lacks (cumulative ack)
7       2     first      tick of inputs[0]
9       1     count      0..38
10      2     hashTick   ticks simulated when `hash` was taken
12      4     hash       FNV-1a 32 over GameModule.serialize()
16      2n    inputs     u16 each, ticks first .. first+count−1
```

Ticks here count from the round's tick 0, not the pump tick in the frame
header; they are u16 and wrap (`unwrapTick`).

- **Redundancy.** Every payload carries all inputs the peer has not
  acknowledged. GAME frames are lost, displaced by PING/PONG and dropped when
  out of order, and none of that matters: the next one repeats everything. At
  most 2 × (8 + 3 + 1) = 24 inputs can be outstanding, so frames stay ≤ 70 bytes.
- An input, once sent, never changes.
- **From which match.** The payload does not say. A phone therefore ignores every
  GAME payload of a new match until its MATCH_START has passed, which the host has
  then sent and the guest received: before that it may be one of the match before.
  This loses nothing, because the next one repeats all inputs. RELIABLE messages
  arrive in order and need no such rule.
- **Start.** The host picks `startAt` about 1 s ahead. The guest converts it with
  `ClockSync.tickAt`, so both begin tick 0 together instead of one latency apart.
- **Alignment.** `advantage` = sender's simTick − newest simTick it has seen from
  us. Latency adds to both sides' numbers equally, so half their difference is
  the real lead; the side ahead skips a simulated tick now and then. It never
  skips a frame.
- **wantsDelay.** Delaying my input shortens the *peer's* guesses, so a phone that
  hits its prediction limit has to ask. While either phone asks, both schedule
  local input 3 ticks ahead.
- **Desync check.** `hash` covers the state after `hashTick` ticks, all of them
  final: every 30 ticks, and at the end of the round. A disagreement ends the
  match with BYE desync, and both phones go back to the lobby.
- After the round ends, both phones keep sending these payloads until the next
  round begins: the peer may still need our last inputs to finish the same round.
- An **empty** GAME payload may follow the end of a match. It takes the place of a
  payload that was still waiting to be sent. The receiver ignores it.
- `bad_message`: a wrong length, an unknown flag, `count` > 38, inputs that skip a
  tick or lie 32 or more ticks ahead of the receiver, or a `need` beyond what the
  receiver has sent.

## Advertisement and QR code

How a guest finds the right host, before any connection exists. Encoded and
decoded by `protocol/joinTicket.ts`, pinned by
`protocol/__tests__/joinTicket.test.ts`. These are not session frames; the
advert carries its own version byte.

A ticket is a **join code** and a **name hash**.

- Join code: 4 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (no `I`, `O`,
  `0`, `1`).
- Name hash: FNV-1a 32 (offset basis `0x811c9dc5`, prime `0x01000193`) over the
  UTF-8 bytes of the host's Bluetooth name. An unpaired surrogate is encoded as
  U+FFFD (`ef bf bd`), because Kotlin's default differs.

BLE advert payload, 9 bytes:

```
offset  size  field
0       1     version   1
1       4     code      ASCII
5       4     nameHash  u32, big-endian
```

QR text: `BTGAME1:<code>:<nameHash, 8 lowercase hex digits>`, for example
`BTGAME1:K7QM:0a0b0c0d`.

A reader refuses an advert of another length or version, a code outside the
alphabet, and QR text that does not match exactly.

Name hash test vectors, for the Kotlin side:

| name        | UTF-8 bytes (hex)            | nameHash     |
|-------------|------------------------------|--------------|
| (empty)     |                              | `0x811c9dc5` |
| `a`         | 61                           | `0xe40c292c` |
| `Işıl Ğ 🎮` | 49c59fc4b16c20c49e20f09f8eae | `0xb02362c2` |

## Failures a session reports

Handshake: `version_mismatch`, `role_conflict`, `seed_mismatch`,
`not_a_peer`, `rejected`, `handshake_timeout`.

Link: `connect_failed` (transport could not connect), `link_lost` (transport
went down), `protocol_error` (framing desync, or undecodable frame after
establishment), `peer_unresponsive` (a reliable message exhausted its
retries), `peer_timeout` (no frame at all from an established peer for 3 s —
it sends 60/s), `write_stalled` (a write in flight with none completing for
2 s).

All are values passed to `onFailed`; nothing throws. None of them changes
the bytes on the wire, so none required a version bump.

## Version history

| version | change |
|---------|--------|
| 0       | pre-release placeholder, nothing defined |
| 1       | first wire format: framing, 10 packet types, handshake, reliable channel, PING/PONG clock sync |
| 2       | framework match messages inside RELIABLE (MATCH_START, MOVE_REQ, COMMIT, MOVE_NACK, REMATCH_REQ, BYE); frames unchanged. v1 builds would connect and never answer MATCH_START, so they are refused at the handshake |
| 3       | realtime games: MATCH_START gains `startAt` (8 → 12 bytes), GAME payload layout defined (inputs, acks, hashes); frames unchanged |
| 4       | lobby messages inside RELIABLE (ROOM_HELLO, ROOM_REFUSE, ROOM_STATUS, GAME_PICK, MATCH_OPEN, MATCH_READY, SERIES_REMATCH, ROOM_BYE); frames unchanged. A v3 build would connect and never answer ROOM_HELLO, so it is refused at the handshake |
| 5       | match messages for games with secrets: COMMITMENT, REVEAL, and the input codes for questions and answers; frames and all older messages unchanged. A v4 build would end the room over the first COMMITMENT, so it is refused at the handshake |
| 6       | both players choose the game: GAME_CHOICE from the guest, and gameId 0 in GAME_PICK for no choice yet; the match starts when both are the same. Frames and all other messages unchanged. A v5 host would end the room over the first GAME_CHOICE, so it is refused at the handshake |
