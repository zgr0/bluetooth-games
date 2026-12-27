import { expect } from 'vitest';

import type { GameModule, PlayerIndex } from '../gameModule';
import type { MatchController } from '../match/matchController';
import { xorshift32 } from '../sim/xorshift32';

// framework/ may not import games/, so the turn loop is tested with a tiny
// game of its own: Nim. Take 1..maxTake from the pile; whoever takes the last wins.

export type Nim = { readonly pile: number; readonly toMove: PlayerIndex; readonly winner: 0 | 1 | 2; readonly rng: number };
export type NimView = { readonly pile: number; readonly isMyTurn: boolean; readonly winner: number };

export function nim(o: { id?: number; version?: number; maxTake?: number; twist?: boolean } = {}): GameModule<Nim, NimView, { take: number }> {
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
export function bots(host: Ctl, guest: Ctl, seed: number) {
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
