import { describe, expect, it } from 'vitest';

import { InputPacketCodec, type InputPacket } from '../match/inputPacket';
import { MessageCodec } from '../match/messages';
import { ReplayInstance } from '../sim/replay';
import { DIR, mergeLog, movers, type Movers } from './movers';
import { realtimePair } from './realtimeHarness';

type Pair = ReturnType<typeof realtimePair>;
const phase = (p: Pair['host']) => p.ctl.snapshot().phase;
const AGREE = { hostDiff: -1, guestDiff: -1 };

describe('realtime controller', () => {
  it('both phones start tick 0 together, not one latency apart, whatever their clocks say', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const m = realtimePair({ options: 'bad', seed, offsetMs: seed * 1_234_567 - 6_000_000 });
      expect(m.runTicks(10)).toBe(true);
      // One tick of phase between the loops, half a tick of clock-sync error.
      expect(Math.abs(m.host.startedAt - m.guest.startedAt), `seed ${seed}`).toBeLessThanOrEqual(25);
    }
  });

  it('rollback: a local press moves the local player on that very tick', () => {
    const m = realtimePair({ options: 'bad', bots: false });
    m.runTicks(60);
    const t = m.host.ctl.stats().tick;
    m.host.press = DIR.RIGHT;
    m.runUntil(() => m.host.ctl.stats().tick > t, 100);
    expect(m.host.rec.inputs[t]![0]).toBe(DIR.RIGHT);
    expect(m.host.ctl.view()!.vx0).toBeGreaterThan(0);
  });

  it('input-delay mode: the press lands 3 ticks later and nothing ever rolls back', () => {
    const m = realtimePair({ options: 'good', mode: 'delay', bots: false });
    m.runTicks(60);
    const t = m.host.ctl.stats().tick;
    m.host.press = DIR.RIGHT;
    m.runTicks(t + 10);
    expect([0, 1, 2, 3, 4].map((i) => m.host.rec.inputs[t + i]![0])).toEqual([0, 0, 0, DIR.RIGHT, DIR.RIGHT]);
    for (const p of m.phones) expect(p.ctl.stats()).toMatchObject({ rollbacks: 0, delay: 3 });
  });

  it.each(['good', 'typical', 'bad'] as const)('input-delay mode agrees tick for tick under %s', (options) => {
    const m = realtimePair({ options, mode: 'delay', seed: 4 });
    expect(m.runTicks(600)).toBe(true);
    expect(m.verdict(600)).toMatchObject(AGREE);
    for (const p of m.phones) expect(p.ctl.stats().rollbacks).toBe(0);
  });

  it('remoteView trails view by exactly two ticks', () => {
    const m = realtimePair({ options: 'typical' });
    m.runTicks(100);
    expect(m.host.ctl.view()!.tick - m.host.ctl.remoteView()!.tick).toBe(2);
  });

  it('confirmedView never shows a guess: it always matches a plain replay of the real inputs', () => {
    const m = realtimePair({ options: 'bad', seed: 5 });
    m.runTicks(30);
    let behind = 0;
    const seen: [number, Movers][] = [];
    while (m.host.ctl.stats().confirmed < 300) {
      m.run(17);
      const s = m.host.ctl.stats();
      if (s.confirmed < s.tick) behind++;
      seen.push([s.confirmed, { ...m.host.ctl.confirmedView()! }]);
    }
    m.runTicks(400);
    expect(behind).toBeGreaterThan(50);
    const truth = new ReplayInstance(movers(), m.host.ctl.roundSeed(), mergeLog(m.host.rec.inputs, m.guest.rec.inputs, 400));
    for (const [ticks, state] of seen) {
      while (truth.tick() < ticks) truth.advance();
      expect(state, `after ${ticks} ticks`).toEqual(truth.current());
    }
  });

  it('a guest whose sim drifts is caught as a desync on both phones', () => {
    const m = realtimePair({ options: 'typical', guestGame: movers({ skewAt: 95 }) });
    m.runUntil(() => m.phones.every((p) => phase(p).kind === 'ended'), 6000);
    for (const p of m.phones) {
      expect(phase(p)).toMatchObject({ kind: 'ended', reason: { kind: 'desync' } });
      // Hashes are compared every 30 ticks: caught at 120, not seconds later.
      expect(p.ctl.stats().tick).toBeLessThan(160);
    }
  });

  it('a 500 ms outage: both sims wait at the limit, frames never stop, then they agree again', () => {
    const m = realtimePair({ options: 'typical' });
    m.runTicks(120);
    const pumps = m.host.session.stats().pumps;
    const frames = m.host.session.sentByType.reduce((a, b) => a + b, 0);
    m.link.setOptions({ dropRate: 1 });
    m.run(500);
    for (const p of m.phones) {
      expect(p.ctl.stats().waits).toBeGreaterThan(10);
      expect(p.ctl.stats().depth).toBe(8);
    }
    expect(m.host.session.stats().pumps - pumps).toBeGreaterThanOrEqual(29);
    expect(m.host.session.sentByType.reduce((a, b) => a + b, 0) - frames).toBe(m.host.session.stats().pumps - pumps);
    m.link.setOptions({ dropRate: 0 });
    expect(m.runTicks(600)).toBe(true);
    expect(m.verdict(600)).toMatchObject(AGREE);
    for (const p of m.phones) expect(p.ctl.stats().maxRollback).toBeLessThanOrEqual(8);
  });

  it('hitting the limit turns on 3 ticks of delay on BOTH phones, and a calm link turns it off', () => {
    const m = realtimePair({ options: 'good' });
    m.runTicks(60);
    for (const p of m.phones) expect(p.ctl.stats().delay).toBe(0);
    m.link.setOptions({ dropRate: 1 });
    m.run(300);
    m.link.setOptions({ dropRate: 0 });
    m.run(300);
    for (const p of m.phones) expect(p.ctl.stats().delay).toBe(3);
    m.run(8000);
    for (const p of m.phones) expect(p.ctl.stats().delay).toBe(0);
    const n = Math.min(...m.phones.map((p) => p.ctl.stats().confirmed));
    expect(m.verdict(n)).toMatchObject(AGREE);
  });

  it('delay asked for by one phone alone still reaches the other', () => {
    const m = realtimePair({ options: 'good' });
    m.runTicks(60);
    // Only the host goes deaf for a moment: it alone runs out of guesses.
    m.host.loop.stop();
    m.run(250);
    m.host.loop.start();
    m.run(300);
    for (const p of m.phones) expect(p.ctl.stats().delay).toBe(3);
    expect(m.runTicks(300)).toBe(true);
    expect(m.verdict(300)).toMatchObject(AGREE);
  });

  it('a phone that lost time is waited for: the two presents come back together', () => {
    const m = realtimePair({ options: 'good' });
    m.runTicks(60);
    m.guest.loop.stop(); // JS thread blocked
    m.run(130);
    m.guest.loop.start();
    m.run(100);
    const gap = () => m.host.ctl.stats().tick - m.guest.ctl.stats().tick;
    // Out of the tolerance below. (Not more: the host also stopped at its limit.)
    expect(gap()).toBeGreaterThan(2);
    m.run(10_000);
    expect(Math.abs(gap())).toBeLessThanOrEqual(2);
    expect(m.host.ctl.stats().skips).toBeGreaterThan(0);
  });

  it('a finished round: same winner and board on both phones, then a rematch', () => {
    for (const options of ['good', 'bad'] as const) {
      const m = realtimePair({ options, game: movers({ goal: 2 }), seed: 6 });
      const wins = [0, 0];
      for (let round = 0; round < 3; round++) {
        expect(m.runUntil(() => m.phones.every((p) => phase(p).kind === 'round_over'), 120_000), `${options} round ${round}`).toBe(true);
        const h = phase(m.host);
        const g = phase(m.guest);
        if (h.kind !== 'round_over' || g.kind !== 'round_over' || h.result.kind !== 'win') throw new Error('unreachable');
        expect(g.result).toEqual(h.result);
        expect(m.guest.ctl.view()).toEqual(m.host.ctl.view());
        expect(m.host.ctl.remoteView()).toEqual(m.host.ctl.view());
        wins[h.result.player]!++;
        for (const p of m.phones) {
          expect(p.ctl.snapshot().score).toEqual(wins);
          expect(p.ctl.requestRematch()).toBe(true);
        }
        expect(m.runUntil(() => m.phones.every((p) => phase(p).kind === 'playing' && p.ctl.stats().tick > 5), 5000)).toBe(true);
      }
    }
  });

  it('a rematch asked for before the other phone has finished the round is not lost', () => {
    const start = () => realtimePair({ options: { rttMs: 150 }, game: movers({ goal: 1 }), seed: 6 });
    // Same seed, same match: a first run tells at which tick it ends.
    const probe = start();
    probe.runUntil(() => phase(probe.host).kind === 'round_over', 120_000);
    const end = probe.host.rec.hashes.findIndex((h, t) => h === probe.host.rec.hashes[t + 1]);
    expect(end).toBeGreaterThan(0);

    const m = start();
    // Two ticks past the end, so that a PING cannot displace the only frame with the last input.
    while (m.host.ctl.stats().tick <= end + 2) m.run(1);
    // The host has simulated the end but not confirmed it, and now hangs for a
    // moment. The guest finishes, and its player taps rematch at once.
    m.host.loop.stop();
    expect(m.runUntil(() => phase(m.guest).kind === 'round_over', 1000)).toBe(true);
    expect(phase(m.host).kind).toBe('playing');
    expect(m.guest.ctl.requestRematch()).toBe(true);
    m.run(200);
    expect(phase(m.host).kind).toBe('playing');

    m.host.loop.start();
    m.run(100);
    expect(phase(m.host)).toMatchObject({ kind: 'round_over', peerRematch: true });
    expect(m.host.ctl.requestRematch()).toBe(true);
    expect(m.runUntil(() => m.phones.every((p) => phase(p).kind === 'playing' && p.ctl.stats().tick > 5), 5000)).toBe(true);
  });

  it('once play stops, both views settle on the last board and stay there', () => {
    const m = realtimePair({ options: 'good', mode: 'delay', game: movers({ goal: 1 }), seed: 6 });
    m.runUntil(() => m.phones.every((p) => phase(p).kind === 'round_over'), 120_000);
    const board = { ...m.host.ctl.view()! }; // a copy: the state itself is reused
    m.host.ctl.leave();
    m.run(1000);
    for (const p of m.phones) {
      expect(phase(p).kind).toBe('ended');
      expect(p.ctl.view()).toEqual(board);
      expect(p.ctl.remoteView()).toEqual(board);
    }
  });

  it('leaving tells the peer', () => {
    const m = realtimePair();
    m.runTicks(30);
    m.guest.ctl.leave();
    m.run(1000);
    expect(phase(m.host)).toEqual({ kind: 'ended', reason: { kind: 'peer_left' } });
    expect(phase(m.guest)).toEqual({ kind: 'ended', reason: { kind: 'left' } });
    expect(m.host.ctl.view()).not.toBeNull();
  });

  describe('payloads a correct peer never sends', () => {
    /** Send one hand-made GAME payload from the guest and let it arrive. */
    const inject = (m: Pair, edit: (p: InputPacket, tick: number) => void) => {
      m.guest.loop.stop();
      const c = new InputPacketCodec();
      const s = m.guest.ctl.stats();
      Object.assign(c.out, { round: 0, simTick: s.tick, need: s.confirmed, first: s.tick, count: 0 });
      edit(c.out, s.tick);
      m.guest.session.setGamePayload(c.encode());
      for (let i = 0; i < 4; i++) m.guest.session.pump(100_000 + i);
      m.run(100);
    };
    const bad = { kind: 'ended', reason: { kind: 'bad_message' } };

    it.each<[string, (p: InputPacket, tick: number) => void]>([
      ['inputs that skip a tick', (p, t) => ((p.first = t + 5), (p.count = 1))],
      ['an ack for a tick never sent', (p, t) => (p.need = t + 50)],
    ])('%s: bad_message', (_, edit) => {
      const m = realtimePair();
      m.runTicks(60);
      inject(m, edit);
      expect(phase(m.host)).toEqual(bad);
    });

    it('undecodable bytes: bad_message', () => {
      const m = realtimePair();
      m.runTicks(60);
      m.guest.loop.stop();
      m.guest.session.setGamePayload(Uint8Array.of(1, 2, 3));
      for (let i = 0; i < 4; i++) m.guest.session.pump(100_000 + i);
      m.run(100);
      expect(phase(m.host)).toEqual(bad);
    });

    it('a turn-based message: bad_message', () => {
      const m = realtimePair();
      m.runTicks(60);
      m.guest.session.sendReliable(new MessageCodec().moveReq(0, 1));
      m.run(200);
      expect(phase(m.host)).toEqual(bad);
    });

    it('another round: ignored', () => {
      const m = realtimePair();
      m.runTicks(60);
      inject(m, (p, t) => ((p.round = 9), (p.first = t + 5), (p.count = 1)));
      expect(phase(m.host).kind).toBe('playing');
    });
  });
});
