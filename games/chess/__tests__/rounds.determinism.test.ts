/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { compareReplays, ReplayInstance, type InputEvent } from '../../../framework/sim/replay';
import { xorshift32 } from '../../../framework/sim/xorshift32';
import { chessBot } from '../bot';
import { chess, chess10, clockAt, moverOf, type ChessGameState, type EndReason } from '../chess';
import { mv } from './fen';

// Whole rounds of the game as it is played: colours, offers, resigning and the
// clock. The rules alone are in replay.determinism.test.ts. If a golden hash
// changes, so did the rules or the serializer: bump the game's version.

const FULL = import.meta.env.MODE === 'full';
const [RESIGN, DRAW, DECLINE, FLAG] = (['resign', 'draw', 'decline', 'flag'] as const).map((kind) => chess.encodeInput({ kind })) as [number, number, number, number];
const TIME = 10 * 60 * 60;

type Recorded = {
  readonly name: string;
  readonly game: typeof chess;
  readonly seed: number;
  readonly log: readonly InputEvent[];
  readonly end: { readonly reason: EndReason; readonly winner: PlayerIndex | null };
  readonly moves: number;
  readonly finalHash: number;
};

const at = (tick: number, player: PlayerIndex, input: number): InputEvent => ({ tick, player, input });

// With seed 1 the guest is White, with seed 2 the host.
const ROUNDS: readonly Recorded[] = [
  {
    name: 'mate, with noise from both: out of turn, illegal, codes that mean nothing',
    game: chess,
    seed: 1,
    log: [
      at(3, 0, mv('e7e5')), at(9, 1, mv('f2f4')), at(9 + 1, 1, mv('e2e4')), at(12, 0, 0xffff), at(20, 0, mv('e7e5')),
      at(31, 0, FLAG), at(33, 1, mv('g2g4')), at(40, 0, mv('d8h4')), at(41, 1, mv('a2a3')), at(42, 0, RESIGN),
    ],
    end: { reason: 'checkmate', winner: 0 },
    moves: 4,
    finalHash: 1195328548,
  },
  {
    name: 'a draw offer that is declined, one that a move declines, and one that is accepted',
    game: chess,
    seed: 2,
    log: [
      at(5, 0, DRAW), at(6, 0, DRAW), at(9, 1, DECLINE), at(10, 0, DRAW), at(11, 0, mv('d2d4')), at(20, 0, DRAW), at(30, 1, mv('d7d5')),
      at(31, 1, DRAW), at(31 + 1, 1, DRAW), at(40, 0, DRAW),
    ],
    end: { reason: 'agreed', winner: null },
    moves: 2,
    finalHash: 3565470436,
  },
  {
    name: 'time: a move after it is refused, and so is a flag before it',
    game: chess10,
    seed: 2,
    log: [at(100, 0, mv('e2e4')), at(200, 0, FLAG), at(100 + TIME - 1, 1, FLAG), at(100 + TIME, 1, mv('e7e5')), at(100 + TIME + 40, 0, FLAG)],
    end: { reason: 'time', winner: 0 },
    moves: 1,
    finalHash: 644517887,
  },
];

/** Two bots, and between their inputs whatever else a phone could send. */
function noisyRound(game: typeof chess, seed: number): { log: InputEvent[]; ticks: number; end: EndReason | undefined } {
  const bots = [chessBot(seed), chessBot(seed + 1000)];
  let r = seed;
  const next = (n: number) => (r = xorshift32(r)) % n;
  let s: ChessGameState = game.init(seed);
  let tick = 0;
  const log: InputEvent[] = [];
  const put = (player: PlayerIndex, input: number) => {
    log.push(at(tick, player, input));
    const inputs = new Uint16Array(2);
    inputs[player] = input;
    s = game.step(s, inputs, tick);
    tick += 1 + next(game === chess ? 5 : 1200);
  };
  while (s.end === null) {
    // Draw offers seldom: every other one is accepted, and the round would be over in no time.
    if (next(3) === 0) put(next(2) as PlayerIndex, next(20) === 0 ? DRAW : [next(0x10000), DECLINE, FLAG][next(3)]!);
    if (s.end !== null) break;
    // A minute or more of thinking now and then, or nobody would ever run out of time.
    if (game === chess10 && next(12) === 0) tick += 60 * 60 * (1 + next(4));
    const player = s.offer >= 0 ? ((1 - s.offer) as PlayerIndex) : moverOf(s);
    if (game === chess10 && clockAt(s, tick)[moverOf(s)] === 0) put(0, FLAG);
    else put(player, game.encodeInput(bots[player]!(game.render.view(s, player)) ?? { kind: 'resign' }));
  }
  return { log, ticks: tick + 1, end: s.end?.reason };
}

describe('chess rounds, replayed', () => {
  it.each(ROUNDS.map((x) => [x.name, x] as const))('%s: identical hashes per tick on two instances, golden final hash', (_, x) => {
    const ticks = x.log.at(-1)!.tick + 1;
    const c = compareReplays(x.game, x.seed, x.log, ticks);
    expect(c.divergedAt).toBeNull();
    const r = new ReplayInstance(x.game, x.seed, x.log);
    for (let t = 0; t < ticks; t++) r.advance();
    expect(r.current().end).toEqual(x.end);
    expect(r.current().moves).toHaveLength(x.moves);
    expect(c.hashA).toBe(x.finalHash);
  });

  const n = FULL ? 150 : 6;
  it(`${n} noisy rounds without a clock, every tick hashed on both instances`, () => {
    for (let seed = 1; seed <= n; seed++) {
      const { log, ticks } = noisyRound(chess, seed);
      expect(compareReplays(chess, seed, log, ticks).divergedAt, `seed ${seed}`).toBeNull();
    }
  }, 120_000);

  it(`${n} noisy rounds on the clock: the log alone gives the same end again`, () => {
    const ends = new Set<string | undefined>();
    for (let seed = 1; seed <= n; seed++) {
      const { log, end } = noisyRound(chess10, seed);
      ends.add(end);
      // Tens of thousands of idle ticks lie between the inputs, and without a deadline they do nothing.
      const [a, b] = [0, 1].map(() => {
        let s = chess10.init(seed);
        for (const e of log) {
          const inputs = new Uint16Array(2);
          inputs[e.player] = e.input;
          s = chess10.step(s, inputs, e.tick);
        }
        return s;
      });
      expect(a).toEqual(b);
      expect(a!.end?.reason).toBe(end);
    }
    expect(ends.size).toBeGreaterThan(1);
    if (FULL) expect(ends).toContain('time');
  }, 120_000);
});
