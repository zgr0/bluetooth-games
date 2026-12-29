import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { BLACK, WHITE } from '../board';
import { chessBot } from '../bot';
import { chess, chess10, clockAt, moverOf, type ChessGameState, type ChessIntent } from '../chess';
import { gameFrom } from '../rules';
import { mv, parseFen, sq } from './fen';

const MINUTE = 60 * 60;
const TIME = 10 * MINUTE;

type Game = typeof chess;

/** A round in which this player is White. */
function whiteIs(game: Game, player: PlayerIndex): ChessGameState {
  for (let seed = 1; ; seed++) {
    const s = game.init(seed);
    if (s.white === player) return s;
  }
}

/** The state after one input, which may be refused. */
function put(game: Game, s: ChessGameState, player: PlayerIndex, intent: ChessIntent, tick = 0): ChessGameState {
  const inputs = new Uint16Array(2);
  inputs[player] = game.encodeInput(intent);
  expect(inputs[player]).not.toBe(0);
  return game.step(s, inputs, tick);
}

const say = (kind: 'resign' | 'draw' | 'decline' | 'flag'): ChessIntent => ({ kind });

/** Plays 'e2e4 e7e5', each move `every` ticks after the one before. */
function run(game: Game, s: ChessGameState, moves: string, from = 0, every = 0): ChessGameState {
  moves.split(' ').forEach((m, i) => {
    const next = put(game, s, moverOf(s), { kind: 'move', move: mv(m) }, from + every * i);
    expect(next, m).not.toBe(s);
    s = next;
  });
  return s;
}

/** The same round, but with this position on the board. */
const withBoard = (s: ChessGameState, fen: string): ChessGameState => ({ ...s, rules: gameFrom(parseFen(fen).position, 0, 1) });

describe('playing', () => {
  it('either player can be drawn to be White, and White moves first', () => {
    for (const white of [0, 1] as const) {
      const s = whiteIs(chess, white);
      expect(moverOf(s)).toBe(white);
      expect(chess.render.view(s, white)).toMatchObject({ myColor: WHITE, isMyTurn: true, last: -1, check: -1, sans: [], end: null });
      expect(chess.render.view(s, white).legal).toHaveLength(20);
      const black = (1 - white) as PlayerIndex;
      expect(chess.render.view(s, black)).toMatchObject({ myColor: BLACK, isMyTurn: false, legal: [] });
      // Out of turn, and an illegal move.
      expect(put(chess, s, black, { kind: 'move', move: mv('e7e5') })).toBe(s);
      expect(put(chess, s, black, { kind: 'move', move: mv('e2e4') })).toBe(s);
      expect(put(chess, s, white, { kind: 'move', move: mv('e2e5') })).toBe(s);
    }
  });

  it('shows the last move, the check, the move list and the end', () => {
    const s = run(chess, whiteIs(chess, 0), 'f2f3 e7e5 g2g4 d8h4');
    expect(chess.result(s)).toEqual({ kind: 'win', player: 1 });
    expect(chess.render.view(s, 0)).toMatchObject({
      last: mv('d8h4'),
      check: sq('e1'),
      sans: ['f3', 'e5', 'g4', 'Qh4#'],
      isMyTurn: false,
      legal: [],
      end: { reason: 'checkmate', outcome: 'lost' },
    });
    expect(chess.render.view(s, 1).end).toEqual({ reason: 'checkmate', outcome: 'won' });
  });

  it('a draw by the rules ends the round for both', () => {
    const s = run(chess, whiteIs(chess, 1), 'g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8');
    expect(chess.result(s)).toEqual({ kind: 'draw' });
    for (const p of [0, 1] as const) expect(chess.render.view(s, p).end).toEqual({ reason: 'repetition', outcome: 'draw' });
  });

  it('refuses intents that are none', () => {
    for (const move of [0, -1, Number.NaN, 0x8000, 0xf001, mv('e2e2')]) expect(chess.encodeInput({ kind: 'move', move })).toBe(0);
    for (const none of [{ cell: 4 }, { kind: 'cheat' }, { kind: 'move' }]) expect(chess.encodeInput(none as unknown as ChessIntent)).toBe(0);
  });
});

describe('resigning', () => {
  it('loses, on whoever’s turn it is, and nothing counts after it', () => {
    for (const player of [0, 1] as const) {
      const s = put(chess, whiteIs(chess, 0), player, say('resign'));
      expect(chess.result(s)).toEqual({ kind: 'win', player: 1 - player });
      expect(chess.render.view(s, player).end).toEqual({ reason: 'resign', outcome: 'lost' });
      for (const kind of ['resign', 'draw', 'decline', 'flag'] as const) expect(put(chess, s, 0, say(kind))).toBe(s);
      expect(put(chess, s, 0, { kind: 'move', move: mv('e2e4') })).toBe(s);
    }
  });
});

describe('draw offers', () => {
  const start = whiteIs(chess, 0);

  it('an offer that is accepted is a draw', () => {
    for (const player of [0, 1] as const) {
      const offered = put(chess, start, player, say('draw'));
      expect(chess.render.view(offered, player)).toMatchObject({ offer: 'mine', mayOffer: false });
      expect(chess.render.view(offered, (1 - player) as PlayerIndex)).toMatchObject({ offer: 'theirs' });
      expect(chess.isTerminal(offered)).toBe(false);
      const s = put(chess, offered, (1 - player) as PlayerIndex, say('draw'));
      expect(chess.result(s)).toEqual({ kind: 'draw' });
      expect(chess.render.view(s, 0)).toMatchObject({ offer: '', end: { reason: 'agreed', outcome: 'draw' } });
    }
  });

  it('nobody can accept or decline their own offer', () => {
    const offered = put(chess, start, 0, say('draw'));
    expect(put(chess, offered, 0, say('draw'))).toBe(offered);
    expect(put(chess, offered, 0, say('decline'))).toBe(offered);
    expect(put(chess, start, 1, say('decline'))).toBe(start);
  });

  it('is off the table once declined, and cannot be made again before the next move', () => {
    const declined = put(chess, put(chess, start, 0, say('draw')), 1, say('decline'));
    expect(declined.offer).toBe(-1);
    expect(chess.render.view(declined, 0).mayOffer).toBe(false);
    expect(put(chess, declined, 0, say('draw'))).toBe(declined);
    // The friend may, and so may we after a move.
    expect(put(chess, declined, 1, say('draw')).offer).toBe(1);
    const later = run(chess, declined, 'e2e4');
    expect(chess.render.view(later, 0).mayOffer).toBe(true);
    expect(put(chess, later, 0, say('draw')).offer).toBe(0);
  });

  it('a move declines the friend’s offer, but leaves one’s own on the table', () => {
    expect(run(chess, put(chess, start, 1, say('draw')), 'e2e4').offer).toBe(-1);
    const mine = run(chess, put(chess, start, 0, say('draw')), 'e2e4');
    expect(mine.offer).toBe(0);
    expect(chess.result(put(chess, mine, 1, say('draw')))).toEqual({ kind: 'draw' });
    expect(run(chess, mine, 'e7e5').offer).toBe(-1);
  });
});

describe('the clock', () => {
  const start = whiteIs(chess10, 0);

  it('runs for the player to move, from the start of the round, and is charged at the tick of the move', () => {
    expect(clockAt(start, 0)).toEqual([TIME, TIME]);
    expect(clockAt(start, 90)).toEqual([TIME - 90, TIME]);
    const s = run(chess10, start, 'e2e4', 100);
    expect([s.left, s.since]).toEqual([[TIME - 100, TIME], 100]);
    expect(clockAt(s, 130)).toEqual([TIME - 100, TIME - 30]);
    expect(run(chess10, s, 'e7e5', 350).left).toEqual([TIME - 100, TIME - 250]);
  });

  it('a guest whose ticks are a little behind sees no more time than there is', () => {
    expect(clockAt(run(chess10, start, 'e2e4', 100), 95)).toEqual([TIME - 100, TIME]);
  });

  it('does not run out by itself: nothing changes without an input, however late it is', () => {
    expect(chess10.step(start, new Uint16Array(2), 2 * TIME)).toBe(start);
  });

  it('allows a move in the last tick, and none after it', () => {
    const move: ChessIntent = { kind: 'move', move: mv('e2e4') };
    expect(put(chess10, start, 0, move, TIME - 1).left).toEqual([1, TIME]);
    expect(put(chess10, start, 0, move, TIME)).toBe(start);
    expect(put(chess10, start, 0, move, 3 * TIME)).toBe(start);
  });

  it('the flag counts only once the time is up, whoever says so', () => {
    for (const player of [0, 1] as const) {
      expect(put(chess10, start, player, say('flag'), TIME - 1)).toBe(start);
      for (const tick of [TIME, TIME + 500]) {
        const s = put(chess10, start, player, say('flag'), tick);
        expect(chess10.result(s)).toEqual({ kind: 'win', player: 1 });
        expect(s.left).toEqual([0, TIME]);
        expect(chess10.render.view(s, 0).end).toEqual({ reason: 'time', outcome: 'lost' });
      }
    }
  });

  it('once the time is up nothing else counts: no resigning, and no draw that was still on offer', () => {
    const offered = put(chess10, start, 1, say('draw'), 5);
    for (const player of [0, 1] as const) {
      for (const kind of ['resign', 'draw', 'decline'] as const) expect(put(chess10, offered, player, say(kind), TIME), kind).toBe(offered);
    }
    expect(chess10.result(put(chess10, offered, 0, say('draw'), TIME - 1))).toEqual({ kind: 'draw' });
    expect(chess10.result(put(chess10, offered, 0, say('flag'), TIME))).toEqual({ kind: 'win', player: 1 });
  });

  it('time is a draw against a bare king, and a loss against anything else', () => {
    const bare = withBoard(start, '4k3/8/8/8/8/8/8/Q3K3 w - - 0 1');
    const s = put(chess10, bare, 1, say('flag'), TIME);
    expect(chess10.result(s)).toEqual({ kind: 'draw' });
    expect(s.end).toEqual({ reason: 'time', winner: null });
    const pawn = withBoard(start, '4k3/p7/8/8/8/8/8/Q3K3 w - - 0 1');
    expect(chess10.result(put(chess10, pawn, 1, say('flag'), TIME))).toEqual({ kind: 'win', player: 1 });
  });

  it('stands still after the end', () => {
    const s = put(chess10, run(chess10, start, 'e2e4', 100), 0, say('resign'), 160);
    expect(s.left).toEqual([TIME - 100, TIME - 60]);
    expect(clockAt(s, 9999)).toEqual(s.left);
  });

  it('a game without a clock has no time to run out of', () => {
    const s = run(chess, whiteIs(chess, 0), 'e2e4 e7e5', 1e6, 1e6);
    expect([s.left, s.since]).toEqual([[0, 0], 0]);
    expect(put(chess, s, 1, say('flag'), 1e9)).toBe(s);
  });
});

describe('serialize', () => {
  it('sees a difference in every field but the names of the moves', () => {
    const s = run(chess10, whiteIs(chess10, 0), 'e2e4 e7e5', 100, 100);
    const variants: ChessGameState[] = [
      s,
      { ...s, white: 1 },
      { ...s, offer: 0 },
      { ...s, offer: 1 },
      { ...s, offeredAt: [3, 0] },
      { ...s, offeredAt: [0, 3] },
      { ...s, left: [1, s.left[1]] },
      { ...s, left: [s.left[0], 1] },
      { ...s, since: 7 },
      { ...s, rng: 7 },
      { ...s, moves: [mv('e2e4')] },
      { ...s, moves: [mv('e2e4'), mv('d7d5')] },
      { ...s, rules: whiteIs(chess10, 0).rules },
      ...(['checkmate', 'resign', 'agreed', 'time'] as const).map((reason): ChessGameState => ({ ...s, end: { reason, winner: null } })),
      { ...s, end: { reason: 'time', winner: 0 } },
      { ...s, end: { reason: 'time', winner: 1 } },
    ];
    const out = new Uint8Array(chess10.maxStateBytes);
    const all = variants.map((v) => out.slice(0, chess10.serialize(v, out)).join());
    expect(new Set(all).size).toBe(variants.length);
  });
});

describe('the bot', () => {
  it.each([1, 2, 3, 4, 5])('plays whole rounds with only legal inputs, seed %i', (seed) => {
    const bots = [chessBot(seed), chessBot(seed + 100)];
    let s = chess.init(seed);
    let offers = 0;
    for (let i = 0; i < 400 && !chess.isTerminal(s); i++) {
      for (const p of [0, 1] as const) {
        const intent = bots[p]!(chess.render.view(s, p));
        if (intent === null) continue;
        const next = put(chess, s, p, intent);
        expect(next, JSON.stringify(intent)).not.toBe(s);
        s = next;
        if (s.offer === p) offers++;
      }
    }
    expect(chess.isTerminal(s)).toBe(true);
    expect(offers).toBeGreaterThan(0);
  });

  it('answers a draw offer, sometimes with yes and sometimes with no', () => {
    const offered = put(chess, whiteIs(chess, 0), 0, say('draw'));
    const answers = Array.from({ length: 20 }, (_, i) => chessBot(i + 1)(chess.render.view(offered, 1))!.kind);
    expect(new Set(answers)).toEqual(new Set(['draw', 'decline']));
  });
});
