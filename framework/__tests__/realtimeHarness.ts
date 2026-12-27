import { RoleIntent } from '../../protocol/constants';
import { ProtocolSession } from '../../protocol/session';
import { skewedClock } from '../../transport/fake/clocks';
import { createFakeLink } from '../../transport/fake/FakeTransport';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import type { LinkOptions, ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import type { PlayerIndex, RealtimeGameModule } from '../gameModule';
import { RealtimeController, type RealtimeMode } from '../match/realtimeController';
import { MetricsReporter } from '../metrics';
import { replay } from '../sim/replay';
import { TickLoop, type TickTimer } from '../tickLoop';
import { holdBot, mergeLog, movers, recording } from './movers';

/** Decides what a player holds, once per tick, from what that player's phone shows. */
export type RealtimeBot<S, I> = (view: Readonly<S> | null) => I;

export type RealtimePairOpts<S, I> = {
  game: RealtimeGameModule<S, I>;
  guestGame?: RealtimeGameModule<S, I>;
  bot: (seed: number, me: PlayerIndex) => RealtimeBot<S, I>;
  options?: ProfileName | Partial<LinkOptions>;
  seed?: number;
  mode?: RealtimeMode;
  /** The guest phone's clock: arbitrary offset, plus drift the controllers must absorb. */
  offsetMs?: number;
  driftPpm?: number;
  /** false: nobody presses anything. */
  bots?: boolean;
};

/** `realtimePairOf` with the test game. */
export function realtimePair(o: Partial<RealtimePairOpts<ReturnType<ReturnType<typeof movers>['createState']>, number>> = {}) {
  return realtimePairOf({ ...o, game: o.game ?? movers(), bot: o.bot ?? holdBot });
}

/**
 * Host + guest RealtimeControllers over FakeTransport, wired as the app will:
 * each phone has its own clock and its own 60 Hz TickLoop, the guest's 7 ms
 * out of phase. Both modules are recorded, so what the sims really did is
 * checked from outside the netcode.
 */
export function realtimePairOf<S, I>(o: RealtimePairOpts<S, I>) {
  const seed = o.seed ?? 1;
  const sched = new VirtualScheduler();
  const link = createFakeLink({ scheduler: sched, seed, options: o.options ?? 'good' });
  const game = o.game;
  const guestClock = skewedClock(sched, o.offsetMs ?? 987_654, o.driftPpm ?? 0);
  const guestTimer: TickTimer = { now: () => guestClock.now(), after: (ms, fn) => sched.after(ms, fn), cancel: (id) => sched.cancel(id) };

  const phone = (role: PlayerIndex, module: RealtimeGameModule<S, I>, timer: TickTimer) => {
    const rng = new Xorshift32(deriveSeed(seed, 10 + role));
    const session = new ProtocolSession({
      transport: role === 0 ? link.a : link.b,
      clock: timer,
      roleIntent: role === 0 ? RoleIntent.HOST : RoleIntent.GUEST,
      entropy: () => rng.nextU32(),
    });
    const rec = recording(module);
    const ctl = new RealtimeController(session, rec.module, timer, { mode: o.mode ?? 'rollback' });
    const metrics: string[] = [];
    const reporter = new MetricsReporter(session, ctl, (line) => metrics.push(line));
    const bot = o.bot(deriveSeed(seed, 20 + role), role);
    const p = {
      session,
      rec,
      ctl,
      /** BTGAME_METRIC lines this phone logged. */
      metrics,
      /** Real time the first tick was simulated. */
      startedAt: -1,
      maxUnacked: 0,
      maxDelay: 0,
      /** Set to press by hand instead of the bot. */
      press: null as I | null,
      loop: null as unknown as TickLoop,
    };
    p.loop = new TickLoop({
      timer,
      onTick: (t) => {
        try {
          if (p.press !== null) ctl.setInput(p.press);
          else if (o.bots !== false) ctl.setInput(bot(ctl.view()));
          ctl.update(t);
          reporter.update(t);
          const s = ctl.stats();
          if (p.startedAt < 0 && s.tick > 0) p.startedAt = sched.now();
          p.maxUnacked = Math.max(p.maxUnacked, s.unacked);
          p.maxDelay = Math.max(p.maxDelay, s.delay);
        } finally {
          session.pump(t);
        }
      },
    });
    return p;
  };
  const host = phone(0, game, sched);
  const guest = phone(1, o.guestGame ?? game, guestTimer);
  const phones = [host, guest] as const;

  host.session.start();
  guest.session.start();
  link.a.connect();
  host.loop.start();
  sched.schedule(7, () => guest.loop.start());

  const run = (ms: number) => sched.advanceBy(ms);
  const runUntil = (done: () => boolean, maxMs: number) => {
    const end = sched.now() + maxMs;
    while (!done() && sched.now() < end) run(17);
    return done();
  };
  /** Run until both phones have confirmed at least `ticks` ticks. */
  const runTicks = (ticks: number, maxMs = ticks * 40 + 5000) =>
    runUntil(() => phones.every((p) => p.ctl.stats().confirmed >= ticks), maxMs);

  /**
   * The three-way check: host, guest, and a plain replay of the two players'
   * own inputs must agree on the hash after every one of the first `ticks` ticks.
   */
  const verdict = (ticks: number) => {
    const reference: number[] = [];
    replay(game, host.ctl.roundSeed(), mergeLog(host.rec.inputs, guest.rec.inputs, ticks), ticks, (_, h) => reference.push(h));
    const firstDiff = (a: number[]) => reference.findIndex((h, t) => a[t] !== h);
    return { hostDiff: firstDiff(host.rec.hashes), guestDiff: firstDiff(guest.rec.hashes), ticks: reference.length, finalHash: reference.at(-1)! };
  };
  return { sched, link, host, guest, phones, run, runUntil, runTicks, verdict };
}
