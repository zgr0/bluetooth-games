import { MatchController } from '../../framework/match/matchController';
import { xorshift32 } from '../../framework/sim/xorshift32';
import { TickLoop } from '../../framework/tickLoop';
import { tictactoe, type TttIntent, type TttState, type TttView } from '../../games/tictactoe/tictactoe';
import { RoleIntent } from '../../protocol/constants';
import { ProtocolSession } from '../../protocol/session';
import { createFakeLink } from '../../transport/fake/FakeTransport';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import type { ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';

/**
 * On-device demo until the native RFCOMM module exists: the player is the
 * HOST, and a second, simulated phone (the guest) runs in the same JS
 * runtime, joined by a FakeTransport link with a chosen latency profile.
 *
 * Everything between the two players is the real stack: ProtocolSession
 * (handshake, framing, reliable channel, keepalives), the TickLoops, and the
 * MatchController turn loop. Only the radio is fake.
 *
 * Time: both phones run on one VirtualScheduler, paced to the wall clock by
 * `pace(realMs)`. The UI calls it from a timer; tests call it directly.
 */

export type TttController = MatchController<TttState, TttView, TttIntent>;

export type LocalMatchOptions = {
  profile: ProfileName;
  seed: number;
  /** How long the simulated player "thinks" before a move or a rematch. */
  botThinkMs?: number;
};

/**
 * Longest stretch of virtual time one `pace` call simulates. If the app was
 * paused (backgrounded, debugger), both simulated phones pause too instead of
 * replaying minutes of ticks at once.
 */
export const MAX_CATCH_UP_MS = 1000;

export type LocalMatch = {
  /** The player's side. */
  readonly host: TttController;
  /** The simulated phone. */
  readonly guest: TttController;
  readonly hostSession: ProtocolSession;
  readonly guestSession: ProtocolSession;
  readonly profile: ProfileName;
  /** Advance virtual time to follow the wall clock (any monotonic ms). */
  pace(realMs: number): void;
  /** Virtual ms since the match was created. */
  now(): number;
  /** Stop both phones' loops and hang up. Idempotent. */
  dispose(): void;
};

export function createLocalMatch(o: LocalMatchOptions): LocalMatch {
  const sched = new VirtualScheduler();
  const link = createFakeLink({ scheduler: sched, seed: o.seed, options: o.profile });
  const ra = new Xorshift32(deriveSeed(o.seed, 10));
  const rb = new Xorshift32(deriveSeed(o.seed, 11));
  const hostSession = new ProtocolSession({ transport: link.a, clock: sched, roleIntent: RoleIntent.HOST, entropy: () => ra.nextU32() });
  const guestSession = new ProtocolSession({ transport: link.b, clock: sched, roleIntent: RoleIntent.GUEST, entropy: () => rb.nextU32() });
  const host = new MatchController(hostSession, tictactoe);
  const guest = new MatchController(guestSession, tictactoe);
  const bot = guestBot(guest, o.seed, Math.max(1, Math.round(((o.botThinkMs ?? 700) * 60) / 1000)));

  // Exactly the app wiring: update, then pump — and pump even if update throws.
  const hostLoop = new TickLoop({
    timer: sched,
    onTick: (t) => {
      try {
        host.update(t);
      } finally {
        hostSession.pump(t);
      }
    },
  });
  const guestLoop = new TickLoop({
    timer: sched,
    onTick: (t) => {
      try {
        bot(t);
        guest.update(t);
      } finally {
        guestSession.pump(t);
      }
    },
  });
  hostSession.start();
  guestSession.start();
  link.a.connect();
  hostLoop.start();
  guestLoop.start();

  let origin: number | null = null;
  let disposed = false;
  return {
    host,
    guest,
    hostSession,
    guestSession,
    profile: o.profile,
    pace(realMs) {
      if (disposed) return;
      if (origin === null) origin = realMs - sched.now();
      let target = realMs - origin;
      if (target - sched.now() > MAX_CATCH_UP_MS) {
        // Paused too long: skip the gap rather than simulate it.
        origin += target - sched.now() - MAX_CATCH_UP_MS;
        target = sched.now() + MAX_CATCH_UP_MS;
      }
      if (target > sched.now()) sched.advanceTo(target);
    },
    now: () => sched.now(),
    dispose() {
      if (disposed) return;
      disposed = true;
      hostLoop.stop();
      guestLoop.stop();
      host.dispose();
      guest.dispose();
      hostSession.close();
      guestSession.close();
    },
  };
}

/** The simulated player: picks a random free cell on its turn, always wants a rematch. */
function guestBot(guest: TttController, seed: number, thinkTicks: number): (tick: number) => void {
  let rng = deriveSeed(seed, 20) || 1;
  let readyAt = -1;
  return (tick) => {
    const s = guest.snapshot();
    const p = s.phase;
    const wantsToAct =
      (p.kind === 'playing' && s.view !== null && s.view.isMyTurn && !s.awaitingHost) || (p.kind === 'round_over' && !p.localRematch);
    if (!wantsToAct) {
      readyAt = -1;
      return;
    }
    if (readyAt < 0) readyAt = tick + thinkTicks;
    if (tick < readyAt) return;
    readyAt = -1;
    if (p.kind === 'round_over') {
      guest.requestRematch();
      return;
    }
    const free: number[] = [];
    s.view!.cells.forEach((c, i) => {
      if (c === '') free.push(i);
    });
    rng = xorshift32(rng);
    guest.submit({ cell: free[rng % free.length]! });
  };
}
