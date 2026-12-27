import { expect } from 'vitest';

import { skewedClock } from '../../transport/fake/clocks';
import { createFakeWorld } from '../../transport/fake/FakeNearby';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import type { LinkOptions, ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import type { PeerConnector } from '../../transport/Nearby';
import type { AnyGameModule, GameModule, PlayerIndex } from '../gameModule';
import { Room } from '../room/room';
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
  /** Tamper with what the guest's phone puts on the air. */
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

  const start = (room: Room, timer: TickTimer) => {
    const loop = new TickLoop({ timer, onTick: (t) => room.tick(t) });
    loop.start();
    loops.push(loop);
    return room;
  };
  const entropy = (stream: number) => {
    const rng = new Xorshift32(deriveSeed(seed, stream));
    return () => rng.nextU32();
  };

  const host = start(
    new Room({
      role: 'host', code: CODE, clientId: 1, nickname: 'Ayşe', powerSave: false,
      connector: world.phone('Pixel', HOST_ADDRESS).listen(), clock: sched, entropy: entropy(10), games,
    }),
    sched
  );
  /** Another phone that dials the host. */
  const join = (n: number, code: string): Room => {
    const address = `00:0${n}`;
    const dialled = world.phone(`Guest ${n}`, address).dial(HOST_ADDRESS);
    return start(
      new Room({
        role: 'guest', code, clientId: n, nickname: 'Işıl 🎮', powerSave: true,
        connector: o.guestConnector?.(dialled) ?? dialled, clock: guestTimer, entropy: entropy(10 + n), games: o.guestGames ?? games,
      }),
      guestTimer
    );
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
  /** From the lobby into the first round. */
  const startMatch = () => {
    expect(host.startMatch()).toBe(true);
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
    sched, world, host, guest, rooms, join, run, runUntil, stages, reach, phases, reachPhase, startMatch, playRound, stop,
    link: world.link(HOST_ADDRESS, '00:02'),
  };
}
