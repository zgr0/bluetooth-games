import { describe, expect, it } from 'vitest';

import { xorshift32 } from '../../../framework/sim/xorshift32';
import { BLACK, EMPTY, kindOf, PAWN, fromOf, START_POSITION, toOf, WHITE } from '../board';
import { legalMoves } from '../moves';
import { gameFrom, MAX_STATE_BYTES, newGame, play, serialize, winner, type ChessState } from '../rules';
import { fenOf, mv, parseFen, START_FEN } from './fen';

function game(fen: string): ChessState {
  const f = parseFen(fen);
  return gameFrom(f.position, f.halfmove, f.fullmove);
}

/** Plays 'e2e4 e7e5 ...'. Every move must be accepted. */
function run(s: ChessState, moves: string): ChessState {
  for (const m of moves.split(' ')) {
    const next = play(s, mv(m));
    expect(next, `${m} in ${fenOf(s.position)} (${s.status})`).not.toBe(s);
    s = next;
  }
  return s;
}

const times = (n: number, moves: string) => Array.from({ length: n }, () => moves).join(' ');

function bytes(s: ChessState): number[] {
  const out = new Uint8Array(MAX_STATE_BYTES);
  return Array.from(out.subarray(0, serialize(s, out)));
}

describe('a game', () => {
  it('starts with White to move, and nobody has won', () => {
    const s = newGame();
    expect(s).toEqual({ position: START_POSITION, halfmove: 0, fullmove: 1, history: [], status: 'playing' });
    expect(winner(s)).toBeNull();
  });

  it('counts a full move after each move of Black', () => {
    let s = newGame();
    const seen = [s.fullmove];
    for (const m of ['g1f3', 'g8f6', 'b1c3', 'b8c6']) seen.push((s = run(s, m)).fullmove);
    expect(seen).toEqual([1, 1, 2, 2, 3]);
  });

  it('takes no illegal move: the state stays the very same object', () => {
    const s = newGame();
    const codes = [0, -1, 0xffff, Number.NaN, mv('e2e5'), mv('e7e5'), mv('e4e5'), mv('e2e4q'), mv('e1g1'), mv('a1a1')];
    for (const code of codes) expect(play(s, code), `code ${code}`).toBe(s);
  });

  it('never changes the state it gets', () => {
    let s = newGame();
    for (const m of ['e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5d6', 'g8f6', 'g1f3', 'f6g8', 'f1e2', 'g8f6', 'e1g1']) {
      for (const o of [s, s.position, s.position.board, s.history]) Object.freeze(o);
      const before = JSON.stringify(s);
      const next = run(s, m);
      expect(JSON.stringify(s)).toBe(before);
      s = next;
    }
  });
});

describe('checkmate and stalemate', () => {
  it("fool's mate: Black wins", () => {
    const s = run(newGame(), 'f2f3 e7e5 g2g4 d8h4');
    expect(s.status).toBe('checkmate');
    expect(winner(s)).toBe(BLACK);
  });

  it('back rank mate: White wins', () => {
    const s = run(game('6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1'), 'a1a8');
    expect(s.status).toBe('checkmate');
    expect(winner(s)).toBe(WHITE);
  });

  it('is not mate if the only answer is en passant', () => {
    const s = run(game('8/8/1R6/3k4/2pp4/3N4/4P3/K3R3 w - - 0 1'), 'e2e4');
    expect(legalMoves(s.position)).toEqual([mv('d4e3')]);
    expect(s.status).toBe('playing');
  });

  it('stalemate: nobody wins', () => {
    const s = run(game('7k/8/5K2/8/8/8/8/6Q1 w - - 0 1'), 'g1g6');
    expect(s.status).toBe('stalemate');
    expect(winner(s)).toBeNull();
  });

  it('takes no move after the end', () => {
    const s = run(newGame(), 'f2f3 e7e5 g2g4 d8h4');
    expect(play(s, mv('a2a3'))).toBe(s);
    // Here there are legal moves, but the game is a draw.
    const draw = game('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
    expect(play(draw, mv('e1e2'))).toBe(draw);
  });
});

describe('threefold repetition', () => {
  const SHUFFLE = 'g1f3 g8f6 f3g1 f6g8';

  it('is a draw at the third time, not at the second', () => {
    const twice = run(newGame(), SHUFFLE);
    expect(twice.status).toBe('playing');
    const almost = run(twice, 'g1f3 g8f6 f3g1');
    expect(almost.status).toBe('playing');
    const s = run(almost, 'f6g8');
    expect(s.status).toBe('repetition');
    expect(winner(s)).toBeNull();
  });

  it('need not be in a row', () => {
    // The start position, then another way round, then back again.
    const s = run(newGame(), `${SHUFFLE} b1c3 b8c6 g1f3 g8f6 c3b1 c6b8 f3g1`);
    expect(s.status).toBe('playing');
    expect(run(s, 'f6g8').status).toBe('repetition');
  });

  it('the same squares with the other side to move are another position', () => {
    let s = game('4k3/7p/8/8/8/8/7P/4K3 w - - 0 1');
    s = run(s, 'e1d1 e8d8 d1e1 d8e8'); // second time, White to move
    s = run(s, 'e1d1 e8d8 d1d2 d8d7 d2e1 d7e8'); // third time
    expect(s.status).toBe('repetition');
    // Now the black king takes a step more, so that the turn is the other one.
    let t = game('4k3/7p/8/8/8/8/7P/4K3 w - - 0 1');
    t = run(t, 'e1d1 e8d8 d1e1 d8e8 e1d1 e8d7 d1e1 d7d8 e1d1 d8e8 d1e1'); // the squares a third time, but Black to move
    expect(fenOf(t.position)).toBe('4k3/7p/8/8/8/8/7P/4K3 b - -');
    expect(t.status).toBe('playing');
  });

  it('is another position while castling rights differ', () => {
    const round = 'h1g1 a8b8 g1h1 b8a8';
    const s = run(game('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'), times(2, round));
    // The squares are there for the third time, but at first there were more rights.
    expect(s.status).toBe('playing');
    // The rook moves first. After h1g1 White has lost one right and Black none, but the
    // next position has had the rights of today from the start: its third time.
    const next = run(s, 'h1g1');
    expect(next.status).toBe('playing');
    expect(run(next, 'a8b8').status).toBe('repetition');
  });

  it('is another position while a pawn can take en passant', () => {
    const round = 'g1f3 b8c6 f3g1 c6b8';
    const s = run(newGame(), `e2e4 a7a6 e4e5 d7d5 ${times(2, round)}`);
    // The squares are there for the third time, but at first e5xd6 was possible.
    expect(s.status).toBe('playing');
    // With the knight on f3 it never was, so that position is there for the third time.
    expect(run(s, 'g1f3').status).toBe('repetition');
  });

  it('is the same position if no pawn could take after the double step', () => {
    const s = run(newGame(), `e2e4 ${times(2, 'g8f6 g1f3 f6g8 f3g1')}`);
    expect(s.status).toBe('repetition');
  });
});

describe('fifty-move rule', () => {
  it('is a draw after 50 moves of each side, and not one half-move before', () => {
    const s = run(game('4k3/8/8/8/8/8/R7/4K3 w - - 98 80'), 'a2a3');
    expect([s.halfmove, s.status]).toEqual([99, 'playing']);
    const end = run(s, 'e8e7');
    expect([end.halfmove, end.status]).toEqual([100, 'fifty']);
    expect(winner(end)).toBeNull();
  });

  it('starts again with a pawn move and with a capture', () => {
    const s = game('4k3/8/8/8/8/7p/P6R/4K3 w - - 99 80');
    for (const m of ['a2a3', 'h2h3']) {
      const next = run(s, m);
      expect([next.halfmove, next.status, next.history]).toEqual([0, 'playing', []]);
    }
    expect(run(s, 'e1e2').status).toBe('fifty');
  });

  it('starts again with en passant and with a promotion', () => {
    const ep = run(game('4k3/8/8/8/3p4/8/4P3/4K3 w - - 7 1'), 'e2e4 d4e3');
    expect(ep.halfmove).toBe(0);
    expect(run(game('4k3/P7/8/8/8/8/8/4K3 w - - 99 80'), 'a7a8q').halfmove).toBe(0);
  });

  it('castling does not start it again, although it ends the history', () => {
    const s = run(game('4k3/8/8/8/8/8/8/R3K2R w KQ - 10 1'), 'e1g1');
    expect([s.halfmove, s.history]).toEqual([11, []]);
  });

  it('mate with the last half-move wins', () => {
    const s = run(game('7k/8/6K1/8/8/8/8/R7 w - - 99 80'), 'a1a8');
    expect([s.halfmove, s.status, winner(s)]).toEqual([100, 'checkmate', WHITE]);
  });
});

describe('insufficient material', () => {
  it.each([
    ['king against king', '4k3/8/8/8/8/8/8/4K3', true],
    ['a white knight', '4k3/8/8/8/8/8/8/1N2K3', true],
    ['a black knight', '1n2k3/8/8/8/8/8/8/4K3', true],
    ['a white bishop', '4k3/8/8/8/8/8/8/2B1K3', true],
    ['a black bishop', '2b1k3/8/8/8/8/8/8/4K3', true],
    ['a bishop each, both on dark squares', '4kb2/8/8/8/8/8/8/2B1K3', true],
    ['three bishops, all on dark squares', '4kb2/8/8/8/8/4B3/8/2B1K3', true],
    ['a bishop each, on different colours', '2b1k3/8/8/8/8/8/8/2B1K3', false],
    ['two bishops on different colours', '4k3/8/8/8/8/8/8/2B1KB2', false],
    ['two knights', '4k3/8/8/8/8/8/8/1N2K1N1', false],
    ['a knight each', '1n2k3/8/8/8/8/8/8/1N2K3', false],
    ['a bishop against a knight', '1n2k3/8/8/8/8/8/8/2B1K3', false],
    ['a pawn', '4k3/8/8/8/8/8/P7/4K3', false],
    ['a rook', '4k3/8/8/8/8/8/8/R3K3', false],
    ['a queen', '4k3/8/8/8/8/8/8/Q3K3', false],
  ])('%s', (_, board, draw) => {
    expect(game(`${board} w - - 0 1`).status).toBe(draw ? 'material' : 'playing');
  });

  it('ends the game at the capture that leaves too little', () => {
    const s = run(game('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1'), 'e1e2');
    expect(s.status).toBe('material');
    expect(winner(s)).toBeNull();
  });
});

describe('random games against a plain account of the rules', () => {
  it('repetition and the half-move clock agree with counting positions as text', () => {
    const starts = [START_FEN, '4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1', '4k2r/8/8/8/8/8/8/4K2R w Kk - 0 1', '4k3/3p4/8/8/8/8/4P3/4K3 w - - 0 1'];
    const ends = new Set<string>();
    let r = 7;
    for (let n = 0; n < 60; n++) {
      let s = game(starts[n % starts.length]!);
      const seen = new Map<string, number>([[fenOf(s.position), 1]]);
      let clock = 0;
      while (s.status === 'playing') {
        const moves = legalMoves(s.position);
        r = xorshift32(r);
        const m = moves[r % moves.length]!;
        const { board } = s.position;
        clock = kindOf(board[fromOf(m)]!) === PAWN || board[toOf(m)] !== EMPTY ? 0 : clock + 1;
        s = play(s, m);
        const key = fenOf(s.position);
        const count = (seen.get(key) ?? 0) + 1;
        seen.set(key, count);
        if (s.halfmove !== clock) expect(s.halfmove, key).toBe(clock);
        const drawn = s.status === 'playing' ? count >= 3 || clock >= 100 : s.status === 'repetition' && count !== 3;
        if (drawn) expect.fail(`${key}: ${s.status}, seen ${count} times, clock ${clock}`);
      }
      ends.add(s.status);
    }
    // Otherwise this proves little.
    expect(ends).toContain('repetition');
    expect(ends).toContain('material');
  });
});

describe('serialize', () => {
  it('writes board, turn, rights, en passant, both clocks, status and history', () => {
    const s = run(newGame(), 'e2e4 a7a6 e4e5 d7d5');
    const b = bytes(s);
    expect(b).toHaveLength(72);
    expect(b.slice(0, 64)).toEqual(s.position.board);
    // d6 is square 43, written as 44.
    expect(b.slice(64)).toEqual([WHITE, 15, 44, 0, 0, 3, 0, 0]);
    // Two knight moves later: no en passant, clock 2, and the history starts after the position that had en passant.
    const later = run(s, 'g1f3 b8c6');
    expect(bytes(later).slice(64)).toEqual([WHITE, 15, 0, 2, 0, 4, 0, 1, mv('b8c6') >> 8, mv('b8c6') & 0xff]);
  });

  it('sees a difference in any single field', () => {
    const s = run(newGame(), 'g1f3 g8f6');
    const p = s.position;
    const variants: ChessState[] = [
      s,
      { ...s, position: { ...p, turn: BLACK } },
      { ...s, position: { ...p, castling: 14 } },
      { ...s, position: { ...p, castling: 7 } },
      { ...s, position: { ...p, ep: 0 } },
      { ...s, position: { ...p, ep: 43 } },
      { ...s, position: { ...p, board: p.board.map((piece, i) => (i === 8 ? EMPTY : piece)) } },
      { ...s, halfmove: 3 },
      { ...s, fullmove: 3 },
      { ...s, fullmove: 2 + 256 },
      { ...s, history: [] },
      { ...s, history: [s.history[0]!] },
      { ...s, history: [s.history[1]!, s.history[0]!] },
      ...(['checkmate', 'stalemate', 'material', 'fifty', 'repetition'] as const).map((status) => ({ ...s, status })),
    ];
    expect(new Set(variants.map((v) => bytes(v).join())).size).toBe(variants.length);
  });

  it('fits MAX_STATE_BYTES with the longest history there can be', () => {
    const s: ChessState = { ...newGame(), halfmove: 100, history: Array.from({ length: 100 }, () => mv('g1f3')) };
    expect(bytes(s)).toHaveLength(MAX_STATE_BYTES);
  });
});
