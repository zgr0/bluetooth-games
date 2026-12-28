import { describe, expect, it } from 'vitest';

import { RoleIntent } from '../../protocol/constants';
import { ProtocolSession } from '../../protocol/session';
import { skewedClock } from '../../transport/fake/clocks';
import { createFakeLink } from '../../transport/fake/FakeTransport';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import type { ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import type { PlayerIndex } from '../gameModule';
import { MatchController } from '../match/matchController';
import { MessageCodec } from '../match/messages';
import { RealtimeController } from '../match/realtimeController';
import { MatchPort, matchSeed } from '../room/matchPort';
import { isRoomMessage, RoomCodec, RoomMsgType } from '../room/roomMessages';
import { seedForRound } from '../sim/seed';
import { replay } from '../sim/replay';
import { TickLoop, type TickTimer } from '../tickLoop';
import { holdBot, mergeLog, movers, recording } from './movers';
import { bots, nim } from './nim';

type Playable = { update(tick: number): void; dispose(): void };

/**
 * Two phones that keep one session each while matches come and go: the part of
 * the Room that MatchPort needs. The host's MATCH_OPEN makes the guest open its
 * port and answer MATCH_READY, which makes the host open its own.
 */
function sharedLink<C extends Playable>(
  make: (port: MatchPort, me: PlayerIndex, clock: TickTimer) => C,
  o: { options?: ProfileName; seed?: number } = {}
) {
  const seed = o.seed ?? 1;
  const sched = new VirtualScheduler();
  const link = createFakeLink({ scheduler: sched, seed, options: o.options ?? 'good' });
  const guestClock = skewedClock(sched, 987_654, 0);
  const guestTimer: TickTimer = { now: () => guestClock.now(), after: (ms, fn) => sched.after(ms, fn), cancel: (id) => sched.cancel(id) };
  const lobby = new RoomCodec();

  const phone = (me: PlayerIndex) => {
    const timer: TickTimer = me === 0 ? sched : guestTimer;
    const rng = new Xorshift32(deriveSeed(seed, 10 + me));
    const session = new ProtocolSession({
      transport: me === 0 ? link.a : link.b,
      clock: timer,
      roleIntent: me === 0 ? RoleIntent.HOST : RoleIntent.GUEST,
      entropy: () => rng.nextU32(),
    });
    const p = {
      session,
      matchNo: -1,
      port: null as MatchPort | null,
      match: null as C | null,
      open(matchNo: number) {
        p.match?.dispose();
        p.port?.dispose();
        p.matchNo = matchNo;
        p.port = new MatchPort(session, matchNo);
        p.match = make(p.port, me, timer);
      },
    };
    session.onReliable((b, off, len) => {
      if (!isRoomMessage(b[off]!)) return p.port?.deliver(b, off, len);
      const m = lobby.decode(b, off, len)!;
      if (m.type === RoomMsgType.MATCH_OPEN) {
        p.open(m.matchNo);
        session.sendReliable(lobby.matchReady(m.matchNo));
      } else if (m.type === RoomMsgType.MATCH_READY) p.open(m.matchNo);
    });
    const loop = new TickLoop({
      timer,
      onTick: (t) => {
        try {
          if (p.port !== null && !p.port.closed()) p.match?.update(t);
        } finally {
          session.pump(t);
        }
      },
    });
    return { p, loop };
  };
  const { p: host, loop: hostLoop } = phone(0);
  const { p: guest, loop: guestLoop } = phone(1);
  const phones = [host, guest] as const;

  const run = (ms: number) => sched.advanceBy(ms);
  const runUntil = (done: () => boolean, maxMs: number) => {
    const end = sched.now() + maxMs;
    while (!done() && sched.now() < end) run(17);
    return done();
  };
  const openMatch = (matchNo: number) => {
    expect(host.session.sendReliable(lobby.matchOpen(matchNo, 0, 0, 3, 0, 0)).ok).toBe(true);
    expect(runUntil(() => phones.every((p) => p.matchNo === matchNo), 5000)).toBe(true);
  };
  const established = () => phones.every((p) => p.session.state() === 'established');

  host.session.start();
  guest.session.start();
  link.a.connect();
  hostLoop.start();
  sched.schedule(7, () => guestLoop.start());
  expect(runUntil(established, 5000)).toBe(true);
  return { link, host, guest, phones, run, runUntil, openMatch, established };
}

/** Sessions only: the test makes and drives the ports itself. */
const bareLink = () => {
  const m = sharedLink(() => ({ update: () => {}, dispose: () => {} }));
  m.run(1000); // the guest's clock sync burst leaves no room for GAME frames
  return m;
};

const turns = (o?: { options?: ProfileName; seed?: number }) => sharedLink((port) => new MatchController(port, nim()), o);

const realtime = (seed: number) =>
  sharedLink(
    (port, me, clock) => {
      const rec = recording(movers());
      const ctl = new RealtimeController(port, rec.module, clock, { mode: 'rollback' });
      const bot = holdBot(deriveSeed(seed, 20 + me));
      return {
        rec,
        ctl,
        update(t: number) {
          ctl.setInput(bot());
          ctl.update(t);
        },
        dispose: () => ctl.dispose(),
      };
    },
    { options: 'typical', seed }
  );

const START = new MessageCodec().matchStart(1, 1, 0, 1, 0).slice();
const MOVE = new MessageCodec().moveReq(0, 1).slice();
const CUT = { kind: 'link_lost' } as const;

describe('MatchPort', () => {
  it.each(['good', 'typical', 'bad'] as const)(
    '%s: two matches in a row over one session: the first leaves with BYE, the session stays established, the second plays a round to the end',
    (options) => {
      const m = turns({ options, seed: 5 });
      m.openMatch(1);
      const [h1, g1] = [m.host.match!, m.guest.match!];
      expect(m.runUntil(() => g1.snapshot().phase.kind === 'playing', 5000)).toBe(true);

      g1.leave();
      expect(m.guest.port!.closed()).toBe(false); // the BYE is not out yet
      expect(m.runUntil(() => m.phones.every((p) => p.port!.closed()), 3000)).toBe(true);
      expect(g1.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'left' } });
      expect(h1.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'peer_left' } });
      expect(m.established()).toBe(true);

      m.openMatch(2);
      const [h2, g2] = [m.host.match!, m.guest.match!];
      const play = bots(h2, g2, 99);
      const over = () => [h2, g2].every((c) => c.snapshot().phase.kind === 'round_over');
      expect(m.runUntil(() => (play(), over()), 20_000)).toBe(true);
      expect(g2.stateHash()).toBe(h2.stateHash());
      expect(g2.snapshot().score).toEqual(h2.snapshot().score);
      expect(m.established()).toBe(true);
    }
  );

  it('the two matches use different seeds', () => {
    const m = turns();
    const seeds = [1, 2].map((no) => {
      m.openMatch(no);
      expect(m.runUntil(() => m.guest.match!.snapshot().phase.kind === 'playing', 5000)).toBe(true);
      expect(m.guest.match!.roundSeed()).toBe(m.host.match!.roundSeed());
      return m.host.match!.roundSeed();
    });
    expect(seeds[0]).not.toBe(seeds[1]);
    const s = m.host.session.seed();
    expect(m.host.port!.seed()).toBe(matchSeed(s, 2));
    expect(matchSeed(s, 2)).toBe(seedForRound(s ^ 0x5bd1e995, 2));
  });

  // The same numbers are in docs/wire-format.md: both phones have to come to the same seeds.
  it.each([
    [0xdeadbeef, 1, 0x9fddff7a, [0x6b6bd82a, 0x3796b2e3]],
    [0xdeadbeef, 255, 0x1f798406, [0xad8c06cc, 0xaac721e5]],
    [0x00000001, 1, 0x89bc4c7f, [0x16f5df36, 0x7bd7a62a]],
  ])('session seed %i, match %i: pinned seeds', (session, matchNo, match, rounds) => {
    expect(matchSeed(session, matchNo)).toBe(match);
    expect([0, 1].map((round) => seedForRound(matchSeed(session, matchNo), round))).toEqual(rounds);
  });

  it('two realtime matches in a row: the first is left mid-round, the second plays on in agreement', () => {
    const m = realtime(3);
    const confirmed = (n: number) => () => m.phones.every((p) => p.match!.ctl.stats().confirmed >= n);
    m.openMatch(1);
    expect(m.runUntil(confirmed(200), 15_000)).toBe(true);

    m.host.match!.ctl.leave();
    expect(m.runUntil(() => m.phones.every((p) => p.port!.closed()), 3000)).toBe(true);
    expect(m.guest.match!.ctl.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'peer_left' } });
    expect(m.established()).toBe(true);

    m.openMatch(2);
    const [h, g] = [m.host.match!, m.guest.match!];
    const TICKS = 600;
    expect(m.runUntil(confirmed(TICKS), 30_000)).toBe(true);
    for (const p of [h, g]) expect(p.ctl.snapshot().phase).toEqual({ kind: 'playing', round: 0 });
    // Both sims against a plain replay of the two players' own inputs.
    const reference: number[] = [];
    replay(movers(), h.ctl.roundSeed(), mergeLog(h.rec.inputs, g.rec.inputs, TICKS), TICKS, (_, hash) => reference.push(hash));
    expect(reference).toHaveLength(TICKS);
    expect(h.rec.hashes.slice(0, TICKS)).toEqual(reference);
    expect(g.rec.hashes.slice(0, TICKS)).toEqual(reference);
  });

  it('a realtime match replaced without a goodbye does not disturb the next one', () => {
    // Which frame is in flight at the switch depends on the seed.
    for (let seed = 1; seed <= 20; seed++) {
      const m = realtime(seed);
      m.openMatch(1);
      expect(m.runUntil(() => m.guest.match!.ctl.stats().confirmed >= 60, 10_000)).toBe(true);
      m.openMatch(2);
      m.runUntil(() => m.phones.every((p) => p.match!.ctl.stats().confirmed >= 60), 10_000);
      for (const p of m.phones) expect(p.match!.ctl.snapshot().phase, `seed ${seed}`).toEqual({ kind: 'playing', round: 0 });
    }
  });

  it('closing an old port late costs the new match one payload at most, and it plays on', () => {
    let lost = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const m = realtime(seed);
      const old = new MatchPort(m.guest.session, 0);
      old.setGamePayload(Uint8Array.of(9)); // so that close() has something to replace
      m.run(1000);
      m.openMatch(1);
      const confirmed = (n: number) => () => m.phones.every((p) => p.match!.ctl.stats().confirmed >= n);
      expect(m.runUntil(confirmed(60), 10_000)).toBe(true);

      let empty = 0;
      m.host.session.onGame((_b, _off, len) => {
        if (len === 0) empty++;
      });
      // Close it at the worst moment: the new match's payload is set but not sent.
      const port = m.guest.port!;
      const set = port.setGamePayload.bind(port);
      port.setGamePayload = (bytes) => {
        const r = set(bytes);
        old.close();
        return r;
      };
      expect(m.runUntil(confirmed(400), 20_000)).toBe(true);
      expect(old.closed()).toBe(true);
      expect(empty).toBeLessThanOrEqual(1);
      lost += empty;
      for (const p of m.phones) expect(p.match!.ctl.snapshot().phase).toEqual({ kind: 'playing', round: 0 });
    }
    expect(lost).toBeGreaterThan(0); // it did happen; a PING can take the frame instead
  });

  it('byePassed() tells whether the friend knows about the end', () => {
    const m = turns();
    m.openMatch(1);
    expect(m.runUntil(() => m.guest.match!.snapshot().phase.kind === 'playing', 5000)).toBe(true);
    expect(m.phones.map((p) => p.port!.byePassed())).toEqual([false, false]);
    m.guest.match!.leave();
    m.run(500);
    expect(m.phones.map((p) => p.port!.byePassed())).toEqual([true, true]); // sent, received

    m.openMatch(2);
    while (m.guest.session.sendReliable(new RoomCodec().status(false)).ok);
    m.guest.match!.leave();
    expect(m.guest.port!.closed()).toBe(true);
    expect(m.guest.port!.byePassed()).toBe(false); // refused
  });

  it('a session failure reaches the controller as { kind: \'session\' }', () => {
    const m = turns();
    m.openMatch(1);
    m.link.cut();
    m.run(100);
    for (const p of m.phones) {
      expect(p.match!.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'session', failure: CUT } });
      expect(p.port!.state()).toBe('failed');
      expect(p.port!.failure()).toEqual(CUT);
    }
  });

  it('close() ends the match, not the session', () => {
    const m = bareLink();
    const port = new MatchPort(m.host.session, 1);
    expect([port.state(), port.role(), port.closed()]).toEqual(['established', 'host', false]);
    port.close();
    expect([port.state(), port.closed()]).toEqual(['closed', true]);
    expect(port.sendReliable(MOVE)).toEqual({ ok: false, error: { kind: 'not_established' } });
    expect(m.host.session.pendingReliable()).toBe(0);
    m.run(500);
    expect(m.established()).toBe(true);
  });
});

describe('MatchPort: GAME gate', () => {
  /** What the guest's port hands on, as the host sends. */
  const gate = () => {
    const m = bareLink();
    m.guest.port = new MatchPort(m.guest.session, 1);
    const got: number[] = [];
    m.guest.port.onGame((b, off, len) => got.push(...b.subarray(off, off + len)));
    const send = (n: number) => {
      m.host.session.setGamePayload(Uint8Array.of(n));
      m.run(100);
    };
    return { m, port: m.guest.port, got, send };
  };

  it('a GAME payload before MATCH_START is dropped', () => {
    const { m, got, send } = gate();
    send(1);
    m.host.session.sendReliable(MOVE); // any other message leaves the gate shut
    send(2);
    expect(got).toEqual([]);
    m.host.session.sendReliable(START);
    m.run(100);
    expect(got).toEqual([]); // dropped, not held back
    send(3);
    expect(got).toEqual([3]);
  });

  it('an outgoing MATCH_START opens the gate, unless the channel refused it', () => {
    const { m, port, got, send } = gate();
    while (port.sendReliable(MOVE).ok);
    expect(port.sendReliable(START)).toEqual({ ok: false, error: { kind: 'window_full' } });
    send(1);
    expect(got).toEqual([]);
    m.run(1000);
    expect(port.sendReliable(START).ok).toBe(true);
    send(2);
    expect(got).toEqual([2]);
  });

  it('a payload still waiting when its match closes never reaches the next match', () => {
    const m = bareLink();
    const old = new MatchPort(m.guest.session, 1);
    const next = new MatchPort(m.host.session, 2);
    const got: number[] = [];
    next.onGame((_b, _off, len) => got.push(len));
    next.sendReliable(START);
    m.run(500);

    // The reliable message takes the next frame, so the payload goes out behind it.
    old.setGamePayload(Uint8Array.of(1, 2, 3));
    old.close();
    m.guest.session.sendReliable(MOVE);
    m.run(500);
    expect(got).toEqual([]);

    // A closed port cannot put one there either.
    old.setGamePayload(Uint8Array.of(4));
    m.run(500);
    expect(got).toEqual([]);
  });
});

describe('MatchPort: silence after the end', () => {
  /** A guest port with its gate open and two listeners per event; the first calls `onFirst`. */
  const twoListeners = (onFirst: (port: MatchPort) => void) => {
    const m = bareLink();
    const port = new MatchPort(m.guest.session, 1);
    m.guest.port = port;
    m.host.session.sendReliable(START);
    m.run(200);
    const log: string[] = [];
    const add = (who: string, act: () => void) => {
      port.onReliable(() => (log.push(`${who} reliable`), act()));
      port.onGame(() => (log.push(`${who} game`), act()));
      port.onFailed(() => (log.push(`${who} failed`), act()));
    };
    add('first', () => onFirst(port));
    add('second', () => {});
    const cause = {
      reliable: () => m.host.session.sendReliable(MOVE),
      game: () => m.host.session.setGamePayload(Uint8Array.of(1)),
      failed: () => m.link.cut(),
    };
    return { m, port, log, cause };
  };
  const EVENTS = ['reliable', 'game', 'failed'] as const;

  it.each(EVENTS)('%s reaches every listener once while the port is open', (event) => {
    const { m, log, cause } = twoListeners(() => {});
    cause[event]();
    m.run(500);
    expect(log).toEqual([`first ${event}`, `second ${event}`]);
  });

  it.each(EVENTS.flatMap((e) => [[e, 'close'], [e, 'dispose']] as const))(
    'closed from inside a %s callback by %s(): the waiting listener hears nothing',
    (event, how) => {
      const { m, log, cause } = twoListeners((port) => port[how]());
      cause[event]();
      m.run(500);
      expect(log).toEqual([`first ${event}`]);
    }
  );

  it.each(['close', 'dispose'] as const)('nothing is delivered after %s()', (how) => {
    const { m, port, log, cause } = twoListeners(() => {});
    port[how]();
    expect(port.closed()).toBe(true);
    cause.reliable();
    cause.game();
    m.run(500);
    cause.failed();
    m.run(500);
    expect(log).toEqual([]);
  });

  it('50 disposed ports leave no listener on the session', () => {
    const m = bareLink();
    const s = m.host.session;
    // Bracket access reads the private lists: a leaked listener that stays quiet is still a leak.
    const listeners = () => [s['establishedListeners'], s['failedListeners'], s['reliableListeners'], s['gameListeners']].map((l) => l.length);
    const before = listeners();
    let heard = 0;
    for (let no = 0; no < 50; no++) {
      const port = new MatchPort(s, no);
      port.onEstablished(() => heard++);
      port.onReliable(() => heard++);
      port.onGame(() => heard++);
      port.onFailed(() => heard++);
      port.sendReliable(START);
      m.run(50);
      port.dispose();
      port.dispose();
    }
    expect(listeners()).toEqual(before);
    m.guest.session.sendReliable(MOVE);
    m.guest.session.setGamePayload(Uint8Array.of(1));
    m.run(500);
    m.link.cut();
    m.run(500);
    expect(heard).toBe(0);
  });
});
