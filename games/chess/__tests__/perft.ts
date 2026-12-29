import { EMPTY, fromOf, KING, kindOf, PAWN, promotionOf, toOf, type Position } from '../board';
import { applyMove, inCheck, legalMoves } from '../moves';
import { moveName } from './fen';

/**
 * Published counts, from https://www.chessprogramming.org/Perft_Results (read on
 * 2026-12-29). They are facts about chess: if one does not match, the generator is
 * wrong. Find the position with `divide`. Never change a number here.
 */
export type PerftCase = {
  readonly name: string;
  readonly fen: string;
  /** Leaf nodes at depth 1, 2, 3, ... */
  readonly nodes: readonly number[];
  /** What the last move of every line was, by depth. */
  readonly kinds?: { readonly [depth: number]: Kinds };
};

export type Kinds = {
  readonly captures: number;
  readonly ep: number;
  readonly castles: number;
  readonly promotions: number;
  readonly checks: number;
  readonly mates: number;
};

const kinds = (captures: number, ep: number, castles: number, promotions: number, checks: number, mates: number): Kinds => ({
  captures,
  ep,
  castles,
  promotions,
  checks,
  mates,
});

const POSITION_4 = {
  nodes: [6, 264, 9467, 422333, 15833292],
  kinds: { 2: kinds(87, 0, 6, 48, 10, 0), 3: kinds(1021, 4, 0, 120, 38, 22), 4: kinds(131393, 0, 7795, 60032, 15492, 5) },
};

export const PERFT: readonly PerftCase[] = [
  {
    name: 'start',
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    nodes: [20, 400, 8902, 197281, 4865609],
  },
  {
    name: 'Kiwipete',
    fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq -',
    nodes: [48, 2039, 97862, 4085603, 193690690],
    kinds: { 1: kinds(8, 0, 2, 0, 0, 0), 2: kinds(351, 1, 91, 0, 3, 0), 3: kinds(17102, 45, 3162, 0, 993, 1), 4: kinds(757163, 1929, 128013, 15172, 25523, 43) },
  },
  {
    name: 'position 3',
    fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
    nodes: [14, 191, 2812, 43238, 674624, 11030083],
    kinds: { 1: kinds(1, 0, 0, 0, 2, 0), 2: kinds(14, 0, 0, 0, 10, 0), 3: kinds(209, 2, 0, 0, 267, 0), 4: kinds(3348, 123, 0, 0, 1680, 17) },
  },
  { name: 'position 4', fen: 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', ...POSITION_4 },
  { name: 'position 4, colours swapped', fen: 'r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1', ...POSITION_4 },
  {
    name: 'position 5',
    fen: 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8',
    nodes: [44, 1486, 62379, 2103487, 89941194],
  },
  {
    name: 'position 6',
    fen: 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10',
    nodes: [46, 2079, 89890, 3894594, 164075551],
  },
];

/** How many lines of `depth` moves there are. The last move is counted, not played. */
export function perft(p: Position, depth: number): number {
  const moves = legalMoves(p);
  if (depth === 1) return moves.length;
  let nodes = 0;
  for (const m of moves) nodes += perft(applyMove(p, m), depth - 1);
  return nodes;
}

/** `perft` by first move. Compare it with another engine's to find a wrong position. */
export function divide(p: Position, depth: number): string {
  return legalMoves(p)
    .map((m) => `${moveName(m)}: ${depth === 1 ? 1 : perft(applyMove(p, m), depth - 1)}`)
    .join('\n');
}

/** Looks at every last move, so that two mistakes cannot make up for each other in the total. */
export function perftKinds(p: Position, depth: number): Kinds {
  const n = { captures: 0, ep: 0, castles: 0, promotions: 0, checks: 0, mates: 0 };
  const walk = (at: Position, left: number) => {
    for (const m of legalMoves(at)) {
      const next = applyMove(at, m);
      if (left > 1) {
        walk(next, left - 1);
        continue;
      }
      const [from, to] = [fromOf(m), toOf(m)];
      const kind = kindOf(at.board[from]!);
      const ep = kind === PAWN && at.board[to] === EMPTY && (from & 7) !== (to & 7);
      if (ep) n.ep++;
      if (ep || at.board[to] !== EMPTY) n.captures++;
      if (kind === KING && Math.abs(to - from) === 2) n.castles++;
      if (promotionOf(m) !== 0) n.promotions++;
      if (inCheck(next)) {
        n.checks++;
        if (legalMoves(next).length === 0) n.mates++;
      }
    }
  };
  walk(p, depth);
  return n;
}
