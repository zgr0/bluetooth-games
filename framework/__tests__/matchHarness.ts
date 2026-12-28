import { RoleIntent } from '../../protocol/constants';
import { ProtocolSession } from '../../protocol/session';
import { createFakeLink } from '../../transport/fake/FakeTransport';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import type { LinkOptions, ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import type { GameModule } from '../gameModule';
import { MatchController, type MatchSession } from '../match/matchController';
import { TickLoop } from '../tickLoop';

export type MatchPairOpts<S, V, I> = {
  host: GameModule<S, V, I>;
  guest?: GameModule<S, V, I>;
  options?: ProfileName | Partial<LinkOptions>;
  seed?: number;
  guestVersion?: number;
  /** How a cheater's phone changes a reliable message on its way out. Null: it is never sent, but the phone believes it was. */
  hostSends?: Tamper;
  guestSends?: Tamper;
};

export type Tamper = (bytes: Uint8Array) => Uint8Array | null;

function tampered(s: ProtocolSession, change: Tamper | undefined): MatchSession {
  if (change === undefined) return s;
  return {
    onEstablished: (cb) => s.onEstablished(cb),
    onReliable: (cb) => s.onReliable(cb),
    onFailed: (cb) => s.onFailed(cb),
    pendingReliable: () => s.pendingReliable(),
    close: () => s.close(),
    role: () => s.role(),
    seed: () => s.seed(),
    state: () => s.state(),
    failure: () => s.failure(),
    sendReliable: (bytes) => {
      const b = change(bytes.slice());
      return b === null ? { ok: true, value: 0 } : s.sendReliable(b);
    },
  };
}

/**
 * Host + guest MatchControllers over a FakeTransport link, each driven by its
 * own 60 Hz TickLoop exactly as the app wires them: `update(t)` then `pump(t)`.
 * Shared by framework/ and ui/ tests.
 */
export function matchPair<S, V, I>(o: MatchPairOpts<S, V, I>) {
  const seed = o.seed ?? 1;
  const sched = new VirtualScheduler();
  const link = createFakeLink({ scheduler: sched, seed, options: o.options ?? 'good' });
  const ra = new Xorshift32(deriveSeed(seed, 10));
  const rb = new Xorshift32(deriveSeed(seed, 11));
  const hostSession = new ProtocolSession({ transport: link.a, clock: sched, roleIntent: RoleIntent.HOST, entropy: () => ra.nextU32() });
  const guestSession = new ProtocolSession({
    transport: link.b,
    clock: sched,
    roleIntent: RoleIntent.GUEST,
    entropy: () => rb.nextU32(),
    version: o.guestVersion,
  });
  const host = new MatchController(tampered(hostSession, o.hostSends), o.host, () => ra.nextU32());
  const guest = new MatchController(tampered(guestSession, o.guestSends), o.guest ?? o.host, () => rb.nextU32());

  let beforeTick: ((tick: number) => void) | null = null;
  const hostLoop = new TickLoop({
    timer: sched,
    onTick: (t) => {
      try {
        beforeTick?.(t);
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

  /** Advance virtual time; `each` runs once per host tick, before the controllers update. */
  const run = (ms: number, each?: (tick: number) => void) => {
    beforeTick = each ?? null;
    sched.advanceBy(ms);
    beforeTick = null;
  };
  /** Run until `done()` or `maxMs` elapses; returns whether `done()` became true. */
  const runUntil = (done: () => boolean, maxMs: number, each?: (tick: number) => void) => {
    const end = sched.now() + maxMs;
    while (!done() && sched.now() < end) run(17, each);
    return done();
  };
  return { sched, link, hostSession, guestSession, host, guest, hostLoop, guestLoop, run, runUntil };
}
