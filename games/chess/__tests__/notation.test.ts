import { describe, expect, it } from 'vitest';

import { xorshift32 } from '../../../framework/sim/xorshift32';
import { legalMoves } from '../moves';
import { movePairs, pgnOf, sanOf, type PgnGame } from '../notation';
import { gameFrom, newGame, play, type ChessState } from '../rules';
import { fenOf, mv, parseFen } from './fen';

const game = (fen: string): ChessState => gameFrom(parseFen(fen).position, 0, 1);
const san = (s: ChessState, move: number) => sanOf(s, move, play(s, move));

/** The game's moves in algebraic notation. */
function sansOf(moves: string): string[] {
  let s = newGame();
  return moves.split(' ').map((m) => {
    const name = san(s, mv(m));
    s = play(s, mv(m));
    return name;
  });
}

const OPERA =
  'e2e4 e7e5 g1f3 d7d6 d2d4 c8g4 d4e5 g4f3 d1f3 d6e5 f1c4 g8f6 f3b3 d8e7 b1c3 c7c6 c1g5 b7b5 c3b5 c6b5 c4b5 b8d7 e1c1 a8d8 d1d7 d8d7 h1d1 e7e6 b5d7 f6d7 b3b8 d7b8 d1d8';
const OPERA_SAN =
  'e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#';

describe('algebraic notation', () => {
  it('writes a famous game the way every book does', () => {
    expect(sansOf(OPERA).join(' ')).toBe(OPERA_SAN);
  });

  it.each([
    ['castling short, with check', '5k2/8/8/8/8/8/8/4K2R w K -', 'e1g1', 'O-O+'],
    ['en passant', '4k3/8/8/3pP3/8/8/8/4K3 w - d6', 'e5d6', 'exd6'],
    ['a promotion', '8/P6k/8/8/8/8/8/K7 w - -', 'a7a8n', 'a8=N'],
    ['a promotion with a capture and check', '1n5k/P7/8/8/8/8/8/K7 w - -', 'a7b8q', 'axb8=Q+'],
    ['by file', '4k3/8/8/8/8/8/8/R3K2R w - -', 'a1d1', 'Rd1'],
    ['by file, where both can go', '6k1/8/8/8/8/K7/8/R6R w - -', 'a1d1', 'Rad1'],
    ['by rank', '7k/8/8/R7/8/8/8/R3K3 w - -', 'a1a3', 'R1a3'],
    ['by file before rank', '7k/8/8/8/N7/8/8/K3N3 w - -', 'a4c5', 'Nc5'],
    ['by file although the rank would do as well', '7k/8/8/N7/8/8/8/1K1N4 w - -', 'd1b2', 'Nb2'],
    ['by both, with three queens', '1k6/8/8/8/4Q2Q/8/8/K6Q w - -', 'h4e1', 'Qh4e1'],
    ['a knight that is pinned cannot be meant', '4k3/4r3/8/8/8/8/4N3/N3K3 w - -', 'a1c2', 'Nc2'],
    ['a capture that says which rook', '6k1/8/8/8/8/K7/8/R2p3R w - -', 'h1d1', 'Rhxd1'],
  ])('%s', (_, fen, move, name) => {
    expect(san(game(fen), mv(move))).toBe(name);
  });

  it('gives no two legal moves the same name, in any position of 8 random games', () => {
    let r = 5;
    for (let n = 0; n < 8; n++) {
      // Many pieces of a kind, so that names have something to tell apart.
      let s = n % 2 === 0 ? newGame() : game('1r2k2r/1P4P1/2n1n3/q5q1/Q5Q1/2N1N3/1p4p1/R3K2R w KQk -');
      while (s.status === 'playing' && s.fullmove < 40) {
        const moves = legalMoves(s.position);
        const names = moves.map((m) => san(s, m));
        if (new Set(names).size !== names.length) expect.fail(`${fenOf(s.position)}: ${names.join(' ')}`);
        r = xorshift32(r);
        s = play(s, moves[(r >>> 8) % moves.length]!);
      }
    }
  });

  it('numbers the moves in pairs', () => {
    expect(movePairs([])).toEqual([]);
    expect(movePairs(['e4', 'e5', 'Nf3'])).toEqual(['1. e4 e5', '2. Nf3']);
  });
});

describe('PGN', () => {
  const G: PgnGame = { white: 'Ada', black: 'Can', date: '2026.12.29', sans: OPERA_SAN.split(' '), result: '1-0', seconds: 600 };

  it('has the seven tags in their order, then the moves in lines of at most 79 characters, then the result', () => {
    const text = pgnOf(G);
    const [tags, moves] = text.split('\n\n') as [string, string];
    expect(tags.split('\n')).toEqual([
      '[Event "Bluetooth Games"]',
      '[Site "?"]',
      '[Date "2026.12.29"]',
      '[Round "-"]',
      '[White "Ada"]',
      '[Black "Can"]',
      '[Result "1-0"]',
      '[TimeControl "600"]',
    ]);
    const lines = moves.trimEnd().split('\n');
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(79);
    expect(lines.join(' ')).toBe(`${movePairs(G.sans).join(' ')} 1-0`);
    expect(text.endsWith('1-0\n')).toBe(true);
  });

  it('a name cannot break out of its tag', () => {
    expect(pgnOf({ ...G, white: 'a"]\n[Result "0-1"]\\' })).toContain('[White "a\\"] [Result \\"0-1\\"]\\\\"]\n[Black');
  });

  it('a game without moves or a clock', () => {
    const text = pgnOf({ ...G, sans: [], result: '*', seconds: 0 });
    expect(text).toContain('[TimeControl "-"]');
    expect(text.endsWith('\n\n*\n')).toBe(true);
  });
});
