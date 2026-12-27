import { TickLoop } from '../../framework/tickLoop';
import { RoleIntent } from '../../protocol/constants';
import { ProtocolSession } from '../../protocol/session';
import type { Clock } from '../../transport/Transport';
import { createFakeLink } from '../../transport/fake/FakeTransport';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import type { ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';

/**
 * Two phones in one JS runtime, for the on-device demos until the RFCOMM
 * module exists: the player is the HOST, and a second, simulated phone (the
 * guest) is joined to it by a FakeTransport link with a chosen latency profile.
 *
 * Everything between the two is the real stack: ProtocolSession (handshake,
 * framing, reliable channel, keepalives) and the TickLoops. Only the radio is
 * fake. The game's controllers go on top (localMatch.ts, localPong.ts).
 *
 * Time: both phones run on one VirtualScheduler, paced to the wall clock by
 * `pace(realMs)`. The UI calls it from a timer; tests call it directly.
 */
export type LocalPhones = {
  readonly hostSession: ProtocolSession;
  readonly guestSession: ProtocolSession;
  /** The clock both sessions run on. */
  readonly clock: Clock;
  /** Connect and start ticking. The callbacks run once per tick, before that phone's pump. */
  start(hostTick: (tick: number) => void, guestTick: (tick: number) => void): void;
  /** The host's current tick. */
  hostTick(): number;
  /** Advance virtual time to follow the wall clock (any monotonic ms). */
  pace(realMs: number): void;
  /** Virtual ms since creation. */
  now(): number;
  /** Stop both loops, let the caller drop its controllers, hang up. Idempotent. */
  dispose(dropControllers: () => void): void;
};

/**
 * Longest stretch of virtual time one `pace` call simulates. If the app was
 * paused (backgrounded, debugger), both simulated phones pause too instead of
 * replaying minutes of ticks at once.
 */
export const MAX_CATCH_UP_MS = 1000;

/** Makes a virtual world follow the wall clock: call the result with the time, any monotonic ms. */
export function createPacer(sched: VirtualScheduler): (realMs: number) => void {
  let origin: number | null = null;
  return (realMs) => {
    if (origin === null) origin = realMs - sched.now();
    // Whole ms: the scheduler, like a phone's clock, has no fractions.
    let target = Math.floor(realMs - origin);
    if (target - sched.now() > MAX_CATCH_UP_MS) {
      // Paused too long: skip the gap rather than simulate it.
      origin += target - sched.now() - MAX_CATCH_UP_MS;
      target = sched.now() + MAX_CATCH_UP_MS;
    }
    if (target > sched.now()) sched.advanceTo(target);
  };
}

export function createLocalPhones(profile: ProfileName, seed: number): LocalPhones {
  const sched = new VirtualScheduler();
  const link = createFakeLink({ scheduler: sched, seed, options: profile });
  const ra = new Xorshift32(deriveSeed(seed, 10));
  const rb = new Xorshift32(deriveSeed(seed, 11));
  const hostSession = new ProtocolSession({ transport: link.a, clock: sched, roleIntent: RoleIntent.HOST, entropy: () => ra.nextU32() });
  const guestSession = new ProtocolSession({ transport: link.b, clock: sched, roleIntent: RoleIntent.GUEST, entropy: () => rb.nextU32() });

  // Exactly the app wiring: update, then pump — and pump even if update throws.
  const loop = (session: ProtocolSession, update: (tick: number) => void) =>
    new TickLoop({
      timer: sched,
      onTick: (t) => {
        try {
          update(t);
        } finally {
          session.pump(t);
        }
      },
    });

  let hostLoop: TickLoop | null = null;
  let guestLoop: TickLoop | null = null;
  const follow = createPacer(sched);
  let disposed = false;
  return {
    hostSession,
    guestSession,
    clock: sched,
    start(hostTick, guestTick) {
      hostLoop = loop(hostSession, hostTick);
      guestLoop = loop(guestSession, guestTick);
      hostSession.start();
      guestSession.start();
      link.a.connect();
      hostLoop.start();
      guestLoop.start();
    },
    hostTick: () => hostLoop?.tick() ?? 0,
    pace(realMs) {
      if (!disposed) follow(realMs);
    },
    now: () => sched.now(),
    dispose(dropControllers) {
      if (disposed) return;
      disposed = true;
      hostLoop?.stop();
      guestLoop?.stop();
      dropControllers();
      hostSession.close();
      guestSession.close();
    },
  };
}
