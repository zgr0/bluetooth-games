import { describe, expect, it } from 'vitest';

import { KING, moveOf, PAWN, START_POSITION, type Position } from '../board';
import { applyMove, inCheck, legalMoves } from '../moves';
import { fenOf, moveName, mv, parseFen, sq, START_FEN } from './fen';

const at = (fen: string): Position => parseFen(fen).position;
const names = (p: Position): string[] => legalMoves(p).map(moveName);
/** Legal moves of the piece on one square. */
const from = (p: Position, square: string): string[] => names(p).filter((m) => m.startsWith(square)).sort((a, b) => (a < b ? -1 : 1));

function play(p: Position, ...moves: string[]): Position {
  for (const m of moves) {
    expect(names(p), fenOf(p)).toContain(m);
    p = applyMove(p, mv(m));
  }
  return p;
}

const rights = (p: Position) => fenOf(p).split(' ')[2];

describe('writing positions down', () => {
  it('the start position is the one everybody knows', () => {
    expect(START_POSITION).toEqual(at(START_FEN));
    expect(`${fenOf(START_POSITION)} 0 1`).toBe(START_FEN);
  });

  it('every legal move is a u16 input code other than 0', () => {
    for (const p of [START_POSITION, at('1n5k/P7/8/8/8/8/8/K7 w - -')]) {
      for (const m of legalMoves(p)) {
        expect(m).toBeGreaterThan(0);
        expect(m).toBeLessThan(0x8000);
      }
    }
  });
});

describe('castling', () => {
  const OPEN = 'r3k2r/8/8/8/8/8/8/R3K2R';

  it('moves king and rook, on both sides', () => {
    expect(fenOf(play(at(`${OPEN} w KQkq -`), 'e1g1'))).toBe('r3k2r/8/8/8/8/8/8/R4RK1 b kq -');
    expect(fenOf(play(at(`${OPEN} w KQkq -`), 'e1c1'))).toBe('r3k2r/8/8/8/8/8/8/2KR3R b kq -');
    expect(fenOf(play(at(`${OPEN} b KQkq -`), 'e8g8'))).toBe('r4rk1/8/8/8/8/8/8/R3K2R w KQ -');
    expect(fenOf(play(at(`${OPEN} b KQkq -`), 'e8c8'))).toBe('2kr3r/8/8/8/8/8/8/R3K2R w KQ -');
  });

  it.each([
    ['w', 'e1e2', 'kq'],
    ['w', 'a1b1', 'Kkq'],
    ['w', 'h1g1', 'Qkq'],
    ['b', 'e8e7', 'KQ'],
    ['b', 'a8b8', 'KQk'],
    ['b', 'h8g8', 'KQq'],
    // A rook takes a rook: both sides lose the right on that wing.
    ['w', 'a1a8', 'Kk'],
    ['w', 'h1h8', 'Qq'],
    ['b', 'a8a1', 'Kk'],
    ['b', 'h8h1', 'Qq'],
  ])('%s %s leaves the rights %s', (turn, move, left) => {
    expect(rights(play(at(`${OPEN} ${turn} KQkq -`), move))).toBe(left);
  });

  it('a rook taken by another piece costs the right too, also in a promotion', () => {
    expect(rights(play(at('r3k2r/8/8/8/8/2b5/8/R3K2R b KQkq -'), 'c3a1'))).toBe('Kkq');
    expect(rights(play(at('r3k2r/6P1/8/8/8/8/8/R3K2R w KQkq -'), 'g7h8n'))).toBe('KQq');
  });

  it('does not come back when king or rook goes home again', () => {
    const p = play(at(`${OPEN} w KQkq -`), 'h1g1', 'e8e7', 'g1h1', 'e7e8');
    expect(rights(p)).toBe('Q');
    expect(from(p, 'e1')).toContain('e1c1');
    expect(from(p, 'e1')).not.toContain('e1g1');
  });

  it.each([
    ['out of check', 'e4', false, false],
    ['through f1', 'f4', false, true],
    ['into check on g1', 'g4', false, true],
    ['through d1', 'd4', true, false],
    ['into check on c1', 'c4', true, false],
    ['with only b1 attacked', 'b4', true, true],
    ['with only the rook on a1 attacked', 'a4', true, true],
    ['with only the rook on h1 attacked', 'h4', true, true],
  ])('%s: a black rook on %s', (_, square, short, long) => {
    const p = at('4k3/8/8/8/8/8/8/R3K2R w KQ -');
    const board = p.board.slice();
    board[sq(square)] = at('r3k3/8/8/8/8/8/8/4K3 w - -').board[sq('a8')]!;
    const king = from({ ...p, board }, 'e1');
    expect([king.includes('e1g1'), king.includes('e1c1')]).toEqual([short, long]);
  });

  it('Black may castle with only b8 attacked', () => {
    expect(from(at('r3k2r/8/8/1R6/8/8/8/4K3 b kq -'), 'e8')).toEqual(expect.arrayContaining(['e8c8', 'e8g8']));
  });

  it('needs every square between king and rook empty', () => {
    for (const row of ['RN2K1NR', 'R1B1KB1R']) {
      const king = from(at(`4k3/8/8/8/8/8/8/${row} w KQ -`), 'e1');
      expect(king).not.toContain('e1g1');
      expect(king).not.toContain('e1c1');
    }
  });
});

describe('en passant', () => {
  it('is possible right after the double step, and never later', () => {
    const p = play(START_POSITION, 'e2e4', 'a7a6', 'e4e5', 'd7d5');
    expect(p.ep).toBe(sq('d6'));
    expect(fenOf(play(p, 'e5d6'))).toBe('rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR b KQkq -');
    const late = play(p, 'h2h3', 'h7h6');
    expect(late.ep).toBe(-1);
    expect(names(late)).not.toContain('e5d6');
  });

  it('works for Black', () => {
    const p = play(at('4k3/8/8/8/3p4/8/4P3/4K3 w - -'), 'e2e4');
    expect(fenOf(p)).toBe('4k3/8/8/8/3pP3/8/8/4K3 b - e3');
    expect(fenOf(play(p, 'd4e3'))).toBe('4k3/8/8/8/8/4p3/8/4K3 w - -');
  });

  it('a double step no pawn can take leaves no square behind', () => {
    expect(play(START_POSITION, 'e2e4').ep).toBe(-1);
    // Not over the edge of the board either: h4 and h5 are not next to a4.
    expect(play(at('4k3/8/8/8/7p/8/P7/4K3 w - -'), 'a2a4').ep).toBe(-1);
    expect(play(at('4k3/8/8/7p/8/8/P7/4K3 w - -'), 'a2a4').ep).toBe(-1);
  });

  it('a single step is not a double step', () => {
    expect(play(at('4k3/8/8/8/3p4/4P3/8/4K3 w - -'), 'e3e4').ep).toBe(-1);
  });

  it('is refused if it opens the rank to the own king, as both pawns leave it', () => {
    const p = play(at('8/8/8/8/R2p3k/8/4P3/K7 w - -'), 'e2e4');
    expect(names(p)).not.toContain('d4e3');
    expect(p.ep).toBe(-1);
  });

  it('may take the pawn that gives check', () => {
    const p = play(at('8/8/8/3k4/3p4/8/4P3/K7 w - -'), 'e2e4');
    expect(inCheck(p)).toBe(true);
    expect(names(p)).toContain('d4e3');
  });
});

describe('promotion', () => {
  it.each([
    ['White', '1n5k/P7/8/8/8/8/8/K7 w - -', 'a7', ['a7a8', 'a7b8']],
    ['Black', 'k7/8/8/8/8/8/p7/1N5K b - -', 'a2', ['a2a1', 'a2b1']],
  ])('%s: to four pieces, by a step and by a capture, and to nothing else', (_, fen, pawn, steps) => {
    expect(from(at(fen), pawn)).toEqual(steps.flatMap((s) => ['b', 'n', 'q', 'r'].map((k) => s + k)));
    const legal = legalMoves(at(fen));
    for (const step of steps) {
      expect(legal).not.toContain(mv(step));
      for (const kind of [PAWN, KING, 7]) expect(legal).not.toContain(moveOf(sq(step.slice(0, 2)), sq(step.slice(2)), kind));
    }
  });

  it('puts the chosen piece on the board, in the colour of the pawn', () => {
    const p = at('1n5k/P7/8/8/8/8/8/K7 w - -');
    expect(fenOf(play(p, 'a7a8r'))).toBe('Rn5k/8/8/8/8/8/8/K7 b - -');
    expect(fenOf(play(p, 'a7b8n'))).toBe('1N5k/8/8/8/8/8/8/K7 b - -');
    expect(fenOf(play(at('k7/8/8/8/8/8/p7/1N5K b - -'), 'a2b1q'))).toBe('k7/8/8/8/8/8/8/1q5K w - -');
  });
});

describe('check', () => {
  it('two pieces give check: only the king may move', () => {
    const p = at('4k3/8/8/8/1b6/8/4r3/R2QK3 w - -');
    expect(inCheck(p)).toBe(true);
    // The queen could take the rook, but the bishop would still give check.
    expect(names(p).sort((a, b) => (a < b ? -1 : 1))).toEqual(['e1e2', 'e1f1']);
  });

  it('a pinned piece may move along the pin, and a pinned knight not at all', () => {
    expect(from(at('4k3/4r3/8/8/8/8/4R3/4K3 w - -'), 'e2')).toEqual(['e2e3', 'e2e4', 'e2e5', 'e2e6', 'e2e7']);
    expect(from(at('4k3/4r3/8/8/8/8/4N3/4K3 w - -'), 'e2')).toEqual([]);
  });

  it('kings keep apart', () => {
    expect(names(at('8/8/8/8/8/k7/8/K7 w - -'))).toEqual(['a1b1']);
  });
});

describe('purity', () => {
  it('neither function changes the position it gets', () => {
    for (const fen of ['r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq -', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - -']) {
      const p = at(fen);
      Object.freeze(p.board);
      Object.freeze(p);
      for (const m of legalMoves(p)) legalMoves(applyMove(p, m));
      expect(p).toEqual(at(fen));
    }
  });
});
