import { expect } from 'vitest';

import { RoleIntent } from '../../protocol/constants';
import { ProtocolSession } from '../../protocol/session';
import { skewedClock } from '../../transport/fake/clocks';
import { createFakeWorld } from '../../transport/fake/FakeNearby';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import type { LinkOptions, ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import type { PeerConnector } from '../../transport/Nearby';
import type { AnyGameModule, GameModule, PlayerIndex } from '../gameModule';
import { Room } from '../room/room';
import type { BestOf } from '../room/series';
import { TickLoop, type TickTimer } from '../tickLoop';

export const CODE = 'K7QM';
export const HOST_ADDRESS = '00:01';

/** A round is one move, by either player: 1 = host wins, 2 = guest wins, 3 = draw. */
export function oneMove(o: { id?: number; version?: number } = {}): GameModule<number, number, number> {
  return {
    id: o.id ?? 0xe1,
    version: o.version ?? 1,
    name: 'one move',
    maxStateBytes: 1,
    init: () => 0,
    step: (s, inputs) => {
      const move = inputs[0]! || inputs[1]!;
      return s === 0 && move >= 1 && move <= 3 ? move : s;
    },
    isTerminal: (s) => s !== 0,
    result: (s) => (s === 0 ? null : s === 3 ? { kind: 'draw' } : { kind: 'win', player: (s - 1) as PlayerIndex }),
    serialize: (s, out) => {
      out[0] = s;
      return 1;
    },
    encodeInput: (code) => code,
    render: { view: (s) => s },
  };
}

export type RoomPairOpts = {
  options?: ProfileName | Partial<LinkOptions>;
  seed?: number;
  games?: readonly AnyGameModule[];
  guestCode?: string;
  guestGames?: readonly AnyGameModule[];
  /** Watch or tamper with what a phone does on the air. */
  hostConnector?: (c: PeerConnector) => PeerConnector;
  guestConnector?: (c: PeerConnector) => PeerConnector;
};

/** Two phones in one fake world, each with a Room on its own TickLoop. The guest's clock is far off the host's. */
export function roomPair(o: RoomPairOpts = {}) {
  const seed = o.seed ?? 1;
  const sched = new VirtualScheduler();
  const world = createFakeWorld({ scheduler: sched, seed, options: o.options ?? 'good' });
  const guestClock = skewedClock(sched, 987_654, 0);
  const guestTimer: TickTimer = { now: () => guestClock.now(), after: (ms, fn) => sched.after(ms, fn), cancel: (id) => sched.cancel(id) };
  const games = o.games ?? [oneMove()];
  const loops: TickLoop[] = [];

  const drive = (timer: TickTimer, onTick: (tick: number) => void) => {
    const loop = new TickLoop({ timer, onTick });
    loop.start();
    loops.push(loop);
  };
  const start = (room: Room, timer: TickTimer) => {
    drive(timer, (t) => room.tick(t));
    return room;
  };
  const entropy = (stream: number) => {
    const rng = new Xorshift32(deriveSeed(seed, stream));
    return () => rng.nextU32();
  };

  const hostPhone = world.phone('Pixel', HOST_ADDRESS);
  const listening = hostPhone.listen();
  const host = start(
    new Room({
      role: 'host', code: CODE, clientId: 1, nickname: 'Ayşe', powerSave: false,
      connector: o.hostConnector?.(listening) ?? listening, clock: sched, entropy: entropy(10), games,
    }),
    sched
  );
  /** Another phone that dials the host, or the phone at `to`. */
  const join = (n: number, code: string, to = HOST_ADDRESS): Room => {
    const address = `00:0${n}`;
    const dialled = world.phone(`Guest ${n}`, address).dial(to);
    return start(
      new Room({
        role: 'guest', code, clientId: n, nickname: 'Işıl 🎮', powerSave: true,
        connector: o.guestConnector?.(dialled) ?? dialled, clock: guestTimer, entropy: entropy(10 + n), games: o.guestGames ?? games,
      }),
      guestTimer
    );
  };
  /** A phone with a session but no Room: it says only what the test sends. A guest dials the host; a host listens at `00:0n`, number 1 in the place of our host. */
  const bare = (n: number, role: 'host' | 'guest'): ProtocolSession => {
    const phone = n === 1 ? hostPhone : world.phone(`Bare ${n}`, `00:0${n}`);
    const transport = (role === 'host' ? phone.listen() : phone.dial(HOST_ADDRESS)).open();
    const roleIntent = role === 'host' ? RoleIntent.HOST : RoleIntent.GUEST;
    const session = new ProtocolSession({ transport, clock: sched, roleIntent, entropy: entropy(10 + n) });
    session.start();
    transport.connect();
    drive(sched, (t) => session.pump(t));
    return session;
  };
  const guest = join(2, o.guestCode ?? CODE);
  const rooms = [host, guest] as const;

  const run = (ms: number) => sched.advanceBy(ms);
  const runUntil = (done: () => boolean, maxMs: number) => {
    const end = sched.now() + maxMs;
    while (!done() && sched.now() < end) run(5);
    return done();
  };
  const stages = () => rooms.map((r) => r.view().stage);
  const reach = (stage: string, maxMs = 10_000) => {
    runUntil(() => stages().every((s) => s === stage), maxMs);
    expect(stages()).toEqual([stage, stage]);
  };
  const phases = () => rooms.map((r) => r.match()?.ctl.snapshot().phase.kind ?? null);
  const reachPhase = (phase: string, maxMs = 10_000) => {
    runUntil(() => phases().every((p) => p === phase), maxMs);
    expect(phases()).toEqual([phase, phase]);
  };
  /** The guest chooses, then the host chooses the same. Returns as soon as the host has announced the match. */
  const announce = (gameId = games[0]!.id) => {
    runUntil(() => guest.chooseGame(gameId), 2000);
    expect(runUntil(() => host.view().pick.theirs === gameId, 5000)).toBe(true);
    expect(host.chooseGame(gameId)).toBe(true);
    // It takes no other choice from then on.
    expect(runUntil(() => !host.chooseGame(gameId), 100)).toBe(true);
  };
  /** From the lobby into the first round. */
  const startMatch = (gameId?: number) => {
    announce(gameId);
    reach('match');
    reachPhase('playing');
  };
  /** Waits for the next round, then ends it. */
  const playRound = (winner: PlayerIndex | 'draw') => {
    reachPhase('playing');
    const m = host.match()!;
    expect(m.kind === 'turns' && m.ctl.submit(winner === 'draw' ? 3 : winner + 1)).toBe(true);
    reachPhase('round_over', 3000);
  };
  const stop = () => {
    for (const l of loops) l.stop();
  };

  return {
    sched, world, hostPhone, host, guest, rooms, join, bare, run, runUntil, stages, reach, phases, reachPhase, announce, startMatch, playRound, stop,
    link: world.link(HOST_ADDRESS, '00:02'),
  };
}

export const inLobby = (o?: RoomPairOpts) => {
  const p = roomPair(o);
  p.reach('lobby');
  return p;
};

export const inMatch = (o?: RoomPairOpts, bestOf: BestOf = 3) => {
  const p = inLobby(o);
  expect(p.host.setRounds(bestOf)).toBe(true);
  p.startMatch();
  return p;
};

/** Best of 1, won by the host. */
export const seriesOver = (o?: RoomPairOpts) => {
  const p = inMatch(o, 1);
  p.playRound(0);
  p.reach('series_over');
  return p;
};
