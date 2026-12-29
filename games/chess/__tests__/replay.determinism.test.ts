/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

import type { GameModule, PlayerIndex } from '../../../framework/gameModule';
import { compareReplays, ReplayInstance, type InputEvent } from '../../../framework/sim/replay';
import { xorshift32 } from '../../../framework/sim/xorshift32';
import { legalMoves } from '../moves';
import { MAX_STATE_BYTES, newGame, play, serialize, winner, type ChessState, type Status } from '../rules';
import { mv } from './fen';

// As for the other games: recorded games on two independent instances, and golden
// hashes that pin the rules and the serialization across runtimes. If one changes,
// so did the rules or the serializer.

const FULL = import.meta.env.MODE === 'full';

/** The least that lets the replay tools run the rules. The host is White. Not the module of the real game. */
const chess: GameModule<ChessState, null, number> = {
  id: 255,
  version: 1,
  name: 'chess rules',
  maxStateBytes: MAX_STATE_BYTES,
  init: newGame,
  step: (s, inputs) => play(s, inputs[s.position.turn]!),
  isTerminal: (s) => s.status !== 'playing',
  result: (s) => {
    const w = winner(s);
    return w !== null ? { kind: 'win', player: w } : s.status === 'playing' ? null : { kind: 'draw' };
  },
  serialize,
  encodeInput: (move) => move,
  render: { view: () => null },
};

type Recorded = { readonly name: string; readonly moves: string; readonly status: Status; readonly finalHash: number };

const GAMES: readonly Recorded[] = [
  {
    name: 'Morphy at the opera, 1858: White castles long and mates',
    moves:
      'e2e4 e7e5 g1f3 d7d6 d2d4 c8g4 d4e5 g4f3 d1f3 d6e5 f1c4 g8f6 f3b3 d8e7 b1c3 c7c6 c1g5 b7b5 c3b5 c6b5 c4b5 b8d7 e1c1 a8d8 d1d7 d8d7 h1d1 e7e6 b5d7 f6d7 b3b8 d7b8 d1d8',
    status: 'checkmate',
    finalHash: 1823457450,
  },
  { name: "fool's mate: Black wins", moves: 'f2f3 e7e5 g2g4 d8h4', status: 'checkmate', finalHash: 480834554 },
  {
    name: "Loyd's stalemate in ten moves",
    moves: 'e2e3 a7a5 d1h5 a8a6 h5a5 h7h5 h2h4 a6h6 a5c7 f7f6 c7d7 e8f7 d7b7 d8d3 b7b8 d3h7 b8c8 f7g6 c8e6',
    status: 'stalemate',
    finalHash: 4131181575,
  },
  { name: 'knights out and home again', moves: 'g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8', status: 'repetition', finalHash: 3338813554 },
  { name: 'en passant and two promotions', moves: 'e2e4 a7a6 e4e5 d7d5 e5d6 h7h5 d6c7 h5h4 c7b8n h4h3 b8d7 h3g2 d7f8 g2h1q', status: 'playing', finalHash: 3209374308 },
];

/** Every move, with noise around it: the other player pokes too, and each tries something illegal first. */
function logOf(moves: readonly number[]): InputEvent[] {
  return moves.flatMap((input, i) => {
    const player = (i & 1) as PlayerIndex;
    const tick = 10 * i;
    const both = (t: number, mine: number, theirs: number): InputEvent[] =>
      player === 0 ? [{ tick: t, player: 0, input: mine }, { tick: t, player: 1, input: theirs }] : [{ tick: t, player: 0, input: theirs }, { tick: t, player: 1, input: mine }];
    return [...both(tick, 0xffff, input), ...both(tick + 5, input, mv('e2e5'))];
  });
}

function randomGame(seed: number): { moves: number[]; status: Status } {
  let s = newGame();
  let r = seed;
  const moves: number[] = [];
  while (s.status === 'playing') {
    const legal = legalMoves(s.position);
    r = xorshift32(r);
    const m = legal[r % legal.length]!;
    moves.push(m);
    s = play(s, m);
  }
  return { moves, status: s.status };
}

describe('chess determinism replay', () => {
  it.each(GAMES.map((g) => [g.name, g] as const))('%s: identical hashes per tick on two instances, golden final hash', (_, g) => {
    const moves = g.moves.split(' ').map(mv);
    const log = logOf(moves);
    const ticks = 10 * moves.length;
    const c = compareReplays(chess, 1, log, ticks);
    expect(c.divergedAt).toBeNull();
    const r = new ReplayInstance(chess, 1, log);
    for (let t = 0; t < ticks; t++) r.advance();
    const s = r.current();
    expect(s.status).toBe(g.status);
    // Every recorded move counted, and none of the noise.
    expect(2 * (s.fullmove - 1) + s.position.turn).toBe(moves.length);
    expect(c.hashA).toBe(g.finalHash);
  });

  const n = FULL ? 500 : 10;
  it(`${n} random games to the end, every tick hashed on both instances`, () => {
    const ends = new Set<Status>();
    for (let seed = 1; seed <= n; seed++) {
      const { moves, status } = randomGame(seed);
      ends.add(status);
      const log = moves.map((input, tick) => ({ tick, player: (tick & 1) as PlayerIndex, input }));
      const c = compareReplays(chess, seed, log, moves.length);
      expect(c.divergedAt, `seed ${seed}`).toBeNull();
      expect(c.ticks).toBe(moves.length);
    }
    expect(ends.size).toBeGreaterThan(1);
    if (FULL) expect([...ends].sort((a, b) => (a < b ? -1 : 1))).toEqual(['checkmate', 'fifty', 'material', 'repetition', 'stalemate']);
  }, 120_000);
});
