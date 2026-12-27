import { describe, expect, it } from 'vitest';

import { PROTOCOL_VERSION } from '../../protocol/constants';
import type { ProfileName } from '../../transport/fake/profiles';
import type { GameModule, PlayerIndex } from '../gameModule';
import { BYE_ACK_TIMEOUT_TICKS, type MatchController } from '../match/matchController';
import { MessageCodec } from '../match/messages';
import { replay } from '../sim/replay';
import { xorshift32 } from '../sim/xorshift32';
import { matchPair } from './matchHarness';

// framework/ may not import games/, so the turn loop is tested with a tiny
// inline game: Nim. Take 1..maxTake from the pile; whoever takes the last wins.

type Nim = { readonly pile: number; readonly toMove: PlayerIndex; readonly winner: 0 | 1 | 2; readonly rng: number };
type NimView = { readonly pile: number; readonly isMyTurn: boolean; readonly winner: number };

function nim(o: { id?: number; version?: number; maxTake?: number; twist?: boolean } = {}): GameModule<Nim, NimView, { take: number }> {
  const maxTake = o.maxTake ?? 3;
  return {
    id: o.id ?? 0xe0,
    version: o.version ?? 1,
    name: 'nim',
    maxStateBytes: 7,
    init(seed) {
      const rng = xorshift32(seed);
      return { pile: 7 + (rng % 6), toMove: ((rng >>> 3) & 1) as PlayerIndex, winner: 0, rng };
    },
    step(s, inputs) {
      if (s.winner !== 0) return s;
      const k = inputs[s.toMove]!;
      if (k < 1 || k > maxTake || k > s.pile) return s;
      const pile = s.pile - k;
      return {
        pile,
        toMove: (1 - s.toMove) as PlayerIndex,
        winner: pile === 0 ? ((s.toMove + 1) as 1 | 2) : 0,
        // `twist` = a build whose sim drifts from the other's: desync on the first move.
        rng: o.twist ? xorshift32(s.rng) : s.rng,
      };
    },
    isTerminal: (s) => s.winner !== 0,
    result: (s) => (s.winner === 0 ? null : { kind: 'win', player: (s.winner - 1) as PlayerIndex }),
    serialize(s, out) {
      out[0] = s.pile;
      out[1] = s.toMove;
      out[2] = s.winner;
      new DataView(out.buffer, out.byteOffset).setUint32(3, s.rng);
      return 7;
    },
    encodeInput: (i) => i.take,
    render: { view: (s, viewer) => ({ pile: s.pile, isMyTurn: s.winner === 0 && s.toMove === viewer, winner: s.winner }) },
  };
}

type Ctl = MatchController<Nim, NimView, { take: number }>;

/** Both players move whenever it's their turn, with seeded "random" takes. */
function bots(host: Ctl, guest: Ctl, seed: number) {
  let r = seed;
  return () => {
    for (const c of [host, guest]) {
      const s = c.snapshot();
      if (s.phase.kind !== 'playing' || !s.view?.isMyTurn || s.awaitingHost) continue;
      r = xorshift32(r);
      expect(c.submit({ take: 1 + (r % Math.min(3, s.view.pile)) })).toBe(true);
    }
  };
}

const PROFILES: ProfileName[] = ['good', 'typical', 'bad'];

describe('match controller (turn loop)', () => {
  it.each(PROFILES)('%s: rounds stay in lockstep through rematches', (profile) => {
    const m = matchPair({ host: nim(), options: profile, seed: 5 });
    const play = bots(m.host, m.guest, 99);
    const wins = [0, 0];
    for (let round = 0; round < 4; round++) {
      expect(m.runUntil(() => m.host.snapshot().phase.kind === 'round_over' && m.guest.snapshot().phase.kind === 'round_over', 20_000, play)).toBe(true);
      const hp = m.host.snapshot().phase;
      expect(hp).toMatchObject({ kind: 'round_over', round });
      expect(m.guest.stateHash()).toBe(m.host.stateHash());
      expect(m.guest.commitLog()).toEqual(m.host.commitLog());
      // The commit log is a replayable input log that lands on the same state.
      const ticks = m.host.commitLog().at(-1)!.tick + 1;
      expect(replay(nim(), m.host.roundSeed(), m.host.commitLog(), ticks)).toBe(m.host.stateHash());
      if (hp.kind === 'round_over' && hp.result.kind === 'win') wins[hp.result.player]!++;
      expect(m.host.snapshot().score).toEqual(wins);
      expect(m.guest.snapshot().score).toEqual(wins);

      expect(m.guest.requestRematch()).toBe(true);
      expect(m.guest.requestRematch()).toBe(false);
      m.run(500);
      expect(m.host.snapshot().phase).toMatchObject({ kind: 'round_over', peerRematch: true, localRematch: false });
      expect(m.host.requestRematch()).toBe(true);
      expect(m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 5000)).toBe(true);
      expect(m.host.snapshot().phase).toEqual({ kind: 'playing', round: round + 1 });
      expect(m.guest.roundSeed()).toBe(m.host.roundSeed());
    }
    expect(m.hostSession.failure()).toBeNull();
    expect(m.guestSession.failure()).toBeNull();
  });

  it('guest moves are predicted locally, then confirmed by the host', () => {
    const m = matchPair({ host: nim() });
    m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 3000);
    // Let whoever is first move until it is the guest's turn.
    m.runUntil(() => m.guest.snapshot().view!.isMyTurn, 3000, () => {
      if (m.host.snapshot().view!.isMyTurn) m.host.submit({ take: 1 });
    });
    const before = m.guest.snapshot().view!.pile;
    const seen: boolean[] = [];
    m.guest.onChange((s) => seen.push(s.awaitingHost));
    expect(m.guest.submit({ take: 1 })).toBe(true);
    expect(m.guest.snapshot()).toMatchObject({ awaitingHost: true, view: { pile: before - 1, isMyTurn: false } });
    expect(m.guest.submit({ take: 1 })).toBe(false); // one in flight
    m.run(200);
    expect(m.guest.snapshot()).toMatchObject({ awaitingHost: false, view: { pile: before - 1 } });
    expect(m.host.snapshot().view!.pile).toBe(before - 1);
    expect(seen).toEqual([true, false]);
  });

  it('illegal and out-of-turn moves are refused locally without sending anything', () => {
    const m = matchPair({ host: nim() });
    m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 3000);
    const mover = m.host.snapshot().view!.isMyTurn ? m.host : m.guest;
    const waiter = mover === m.host ? m.guest : m.host;
    const sent = m.hostSession.pendingReliable() + m.guestSession.pendingReliable();
    expect(waiter.submit({ take: 1 })).toBe(false);
    expect(mover.submit({ take: 0 })).toBe(false);
    expect(mover.submit({ take: 4 })).toBe(false);
    expect(m.hostSession.pendingReliable() + m.guestSession.pendingReliable()).toBe(sent);
  });

  it('host NACKs a guest move its step() rejects; the guest drops its prediction', () => {
    // The guest build would allow taking 4; the host's does not.
    const m = matchPair({ host: nim(), guest: nim({ maxTake: 4 }) });
    m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 3000);
    m.runUntil(() => m.guest.snapshot().view!.isMyTurn, 3000, () => {
      if (m.host.snapshot().view!.isMyTurn) m.host.submit({ take: 1 });
    });
    const pile = m.guest.snapshot().view!.pile;
    expect(pile).toBeGreaterThanOrEqual(4);
    expect(m.guest.submit({ take: 4 })).toBe(true);
    expect(m.guest.snapshot().view!.pile).toBe(pile - 4);
    m.run(200);
    expect(m.guest.snapshot()).toMatchObject({ awaitingHost: false, phase: { kind: 'playing' }, view: { pile, isMyTurn: true } });
    expect(m.host.commitLog().every((e) => e.player === 0)).toBe(true);
  });

  it('a diverging sim is caught at the first committed move', () => {
    const m = matchPair({ host: nim(), guest: nim({ twist: true }) });
    m.runUntil(() => m.guest.snapshot().phase.kind === 'ended', 5000, bots(m.host, m.guest, 3));
    const tick = m.host.commitLog()[0]!.tick;
    expect(m.guest.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'desync', tick } });
    m.run(500);
    expect(m.host.snapshot().phase).toMatchObject({ kind: 'ended', reason: { kind: 'desync' } });
    // The guest sent BYE and hung up once it was ACKed; the host may see that
    // as link_lost during its linger — either way its link is down.
    expect(m.guestSession.state()).toBe('closed');
    expect(m.hostSession.state()).not.toBe('established');
  });

  it('different games or rule versions refuse each other with game_mismatch', () => {
    for (const guest of [nim({ id: 0xe1 }), nim({ version: 2 })]) {
      const m = matchPair({ host: nim(), guest });
      m.run(2000);
      expect(m.guest.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'game_mismatch' } });
      expect(m.host.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'game_mismatch' } });
      expect(m.guest.snapshot().view).toBeNull();
    }
  });

  it.each([
    ['guest', 'host'],
    ['host', 'guest'],
  ] as const)('%s leaves mid-match: %s sees peer_left, both hang up cleanly', (leaver, other) => {
    const m = matchPair({ host: nim() });
    m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 3000);
    const L = m[leaver];
    const O = m[other];
    L.leave();
    L.leave();
    expect(L.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'left' } });
    m.run(1000);
    expect(O.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'peer_left' } });
    expect(L.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'left' } });
    const ls = leaver === 'host' ? m.hostSession : m.guestSession;
    // The leaver hung up deliberately, after its BYE was ACKed — not by failing.
    expect(ls.state()).toBe('closed');
    expect(ls.failure()).toBeNull();
    // Last board is still there for the end screen.
    expect(O.snapshot().view).not.toBeNull();
  });

  it('leaver hangs up after BYE_ACK_TIMEOUT_TICKS even if the BYE is never ACKed', () => {
    const m = matchPair({ host: nim() });
    m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 3000);
    m.link.setOptions({ dropRate: 1 });
    m.guest.leave();
    m.run(Math.floor(((BYE_ACK_TIMEOUT_TICKS - 2) * 1000) / 60));
    expect(m.guestSession.state()).toBe('established');
    m.run(100);
    expect(m.guestSession.state()).toBe('closed');
  });

  it('leaving before the session is established just hangs up', () => {
    const m = matchPair({ host: nim() });
    m.guest.leave();
    m.run(100);
    expect(m.guest.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'left' } });
    expect(m.guestSession.state()).toBe('closed');
  });

  it('link loss mid-match ends both sides with the session failure, board kept', () => {
    const m = matchPair({ host: nim() });
    m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 3000);
    m.run(300, bots(m.host, m.guest, 4));
    m.link.cut();
    m.run(100);
    for (const c of [m.host, m.guest]) {
      expect(c.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'session', failure: { kind: 'link_lost' } } });
      expect(c.snapshot().view).not.toBeNull();
      expect(c.submit({ take: 1 })).toBe(false);
      expect(c.requestRematch()).toBe(false);
    }
  });

  it('protocol version mismatch ends in the lobby with the session failure', () => {
    const m = matchPair({ host: nim(), guestVersion: PROTOCOL_VERSION + 1 });
    m.run(2000);
    expect(m.host.snapshot().phase).toEqual({
      kind: 'ended',
      reason: { kind: 'session', failure: { kind: 'version_mismatch', localVersion: PROTOCOL_VERSION, remoteVersion: PROTOCOL_VERSION + 1 } },
    });
    expect(m.host.snapshot().me).toBeNull();
  });

  it('garbage or role-violating messages end the match as bad_message', () => {
    const codec = new MessageCodec();
    const cases: [string, (m: ReturnType<typeof matchPair<Nim, NimView, { take: number }>>) => void, 'host' | 'guest'][] = [
      ['unknown type to guest', (m) => m.hostSession.sendReliable(Uint8Array.of(0x7f)), 'guest'],
      ['COMMIT sent to the host', (m) => m.guestSession.sendReliable(codec.commit(0, 1, 0, 1, 0)), 'host'],
      ['MOVE_REQ sent to the guest', (m) => m.hostSession.sendReliable(codec.moveReq(0, 1)), 'guest'],
      ['MATCH_START sent to the host', (m) => m.guestSession.sendReliable(codec.matchStart(0xe0, 1, 0, 1, 0)), 'host'],
      ['MOVE_NACK sent to the host', (m) => m.guestSession.sendReliable(codec.moveNack(0)), 'host'],
      ['MATCH_START with seed 0', (m) => m.hostSession.sendReliable(Uint8Array.of(0x01, 0xe0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0)), 'guest'],
      ['COMMIT for player 2', (m) => m.hostSession.sendReliable(Uint8Array.of(0x03, 0, 0, 0, 0, 9, 2, 0, 1, 0, 0, 0, 0)), 'guest'],
      ['BYE with an unknown reason', (m) => m.hostSession.sendReliable(Uint8Array.of(0x06, 3)), 'guest'],
      ['MATCH_START for a round out of sequence', (m) => m.hostSession.sendReliable(codec.matchStart(0xe0, 1, 7, 1, 0)), 'guest'],
      [
        'COMMIT whose tick does not advance',
        (m) => {
          m.runUntil(() => m.guest.commitLog().length > 0, 3000, bots(m.host, m.guest, 2));
          const last = m.guest.commitLog().at(-1)!;
          m.hostSession.sendReliable(codec.commit(0, last.tick, 0, 1, m.guest.stateHash()));
        },
        'guest',
      ],
    ];
    for (const [name, inject, victim] of cases) {
      const m = matchPair({ host: nim() });
      m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 3000);
      inject(m);
      m.run(500);
      expect(m[victim].snapshot().phase, name).toEqual({ kind: 'ended', reason: { kind: 'bad_message' } });
    }
  });

  it('a seed that disagrees with our own derivation is a desync before any move', () => {
    const m = matchPair({ host: nim() });
    m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 3000);
    m.runUntil(() => m.guest.snapshot().phase.kind === 'round_over', 10_000, bots(m.host, m.guest, 8));
    m.hostSession.sendReliable(new MessageCodec().matchStart(0xe0, 1, 1, 12345, 0));
    m.run(500);
    expect(m.guest.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'desync', tick: 0 } });
  });

  it('messages for another round are ignored as stale', () => {
    const m = matchPair({ host: nim() });
    m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 3000);
    const codec = new MessageCodec();
    m.guestSession.sendReliable(codec.moveReq(9, 1));
    m.guestSession.sendReliable(codec.rematchReq(9));
    m.hostSession.sendReliable(codec.commit(9, 1, 0, 1, 0));
    m.hostSession.sendReliable(codec.moveNack(9));
    m.hostSession.sendReliable(codec.rematchReq(9));
    m.run(500);
    expect(m.host.snapshot().phase.kind).toBe('playing');
    expect(m.guest.snapshot().phase.kind).toBe('playing');
    expect(m.host.commitLog()).toEqual([]);
  });

  it('a guest move crossing the host\'s round-winning commit leaves no stale prediction', () => {
    // Race: either player may add 1 at any time; first to 3 wins. Unlike
    // turn-based games, the guest can have a move in flight when the host wins.
    type Race = { readonly a: number; readonly b: number; readonly winner: 0 | 1 | 2 };
    const race: GameModule<Race, Race, number> = {
      id: 0xe2,
      version: 1,
      name: 'race',
      maxStateBytes: 3,
      init: () => ({ a: 0, b: 0, winner: 0 }),
      step(s, inputs) {
        if (s.winner !== 0 || (inputs[0] !== 1 && inputs[1] !== 1)) return s;
        const a = s.a + (inputs[0] === 1 ? 1 : 0);
        const b = s.b + (inputs[1] === 1 ? 1 : 0);
        return { a, b, winner: a >= 3 ? 1 : b >= 3 ? 2 : 0 };
      },
      isTerminal: (s) => s.winner !== 0,
      result: (s) => (s.winner === 0 ? null : { kind: 'win', player: (s.winner - 1) as PlayerIndex }),
      serialize: (s, out) => ((out[0] = s.a), (out[1] = s.b), (out[2] = s.winner), 3),
      encodeInput: (n) => n,
      render: { view: (s) => s },
    };
    const m = matchPair({ host: race });
    m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 3000);
    expect(m.host.submit(1)).toBe(true);
    expect(m.host.submit(1)).toBe(true);
    m.run(200);
    // Guest moves; before its MOVE_REQ arrives, the host wins.
    expect(m.guest.submit(1)).toBe(true);
    expect(m.host.submit(1)).toBe(true);
    m.run(500);
    expect(m.host.snapshot().phase.kind).toBe('round_over');
    const g = m.guest.snapshot();
    expect(g.phase.kind).toBe('round_over');
    expect(g.awaitingHost).toBe(false);
    // The end screen shows the authoritative final board, not the dropped guest move.
    expect(g.view).toEqual({ a: 3, b: 0, winner: 1 });
    expect(m.guest.stateHash()).toBe(m.host.stateHash());
  });

  it('a throwing update() still pumps that tick (no missed keepalive)', () => {
    const m = matchPair({ host: nim() });
    let thrown = 0;
    // A buggy UI listener throws on the round start inside host.update().
    m.host.onChange(() => {
      if (thrown++ === 0) throw new Error('ui bug');
    });
    expect(() => m.run(2000)).toThrow('ui bug');
    m.run(1000);
    expect(thrown).toBeGreaterThan(0);
    // One frame per tick, the throwing tick included.
    expect(m.hostSession.stats().pumps).toBe(m.hostLoop.tick());
    expect(m.hostSession.sentByType.reduce((x, y) => x + y, 0)).toBe(m.hostLoop.tick());
  });

  it('dispose stops listening', () => {
    const m = matchPair({ host: nim() });
    m.guest.dispose();
    m.run(1000);
    expect(m.guest.snapshot().phase.kind).toBe('connecting');
  });
});
