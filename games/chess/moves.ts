import {
  BISHOP,
  BLACK,
  BLACK_LONG,
  BLACK_SHORT,
  EMPTY,
  KING,
  KNIGHT,
  PAWN,
  QUEEN,
  ROOK,
  WHITE,
  WHITE_LONG,
  WHITE_SHORT,
  colorOf,
  fromOf,
  kindOf,
  moveOf,
  other,
  pieceOf,
  promotionOf,
  toOf,
  type Color,
  type Position,
} from './board';

/**
 * How the pieces move: the legal moves of a position, and the position after one.
 * Verified against published perft counts (__tests__/perft.ts).
 */

type Squares = readonly number[];

/** Squares one step away in each direction, as far as they are on the board. */
function targets(steps: readonly (readonly [number, number])[]): readonly Squares[] {
  return Array.from({ length: 64 }, (_, s) =>
    steps
      .map(([df, dr]) => [(s & 7) + df, (s >> 3) + dr] as const)
      .filter(([f, r]) => f >= 0 && f < 8 && r >= 0 && r < 8)
      .map(([f, r]) => f + 8 * r)
  );
}

const STRAIGHT = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
const DIAGONAL = [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const;

const KING_TARGETS = targets([...STRAIGHT, ...DIAGONAL]);
const KNIGHT_TARGETS = targets([[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]]);
/** Where a pawn captures, by its colour. */
const PAWN_TARGETS = [targets([[-1, 1], [1, 1]]), targets([[-1, -1], [1, -1]])] as const;

/** For every square, a line of squares to the edge of the board for each direction. */
function lines(directions: readonly (readonly [number, number])[]): readonly (readonly Squares[])[] {
  const step = directions.map((d) => targets([d]));
  return Array.from({ length: 64 }, (_, s) =>
    step
      .map((next) => {
        const line: number[] = [];
        for (let at = next[s]![0]; at !== undefined; at = next[at]![0]) line.push(at);
        return line;
      })
      .filter((line) => line.length > 0)
  );
}

const STRAIGHT_LINES = lines(STRAIGHT);
const DIAGONAL_LINES = lines(DIAGONAL);
const ALL_LINES = lines([...STRAIGHT, ...DIAGONAL]);

const PROMOTIONS = [QUEEN, ROOK, BISHOP, KNIGHT] as const;

/**
 * The castling rights that survive a move from or to a square. Looking at `to` as
 * well is what takes the right away when a rook is captured at home.
 */
const RIGHTS_KEPT: Squares = Array.from({ length: 64 }, (_, s) => {
  if (s === 0) return ~WHITE_LONG;
  if (s === 4) return ~(WHITE_SHORT | WHITE_LONG);
  if (s === 7) return ~WHITE_SHORT;
  if (s === 56) return ~BLACK_LONG;
  if (s === 60) return ~(BLACK_SHORT | BLACK_LONG);
  if (s === 63) return ~BLACK_SHORT;
  return ~0;
});

function sliderOn(board: Squares, along: readonly Squares[], a: number, b: number): boolean {
  for (const line of along) {
    for (const s of line) {
      const piece = board[s]!;
      if (piece === EMPTY) continue;
      if (piece === a || piece === b) return true;
      break;
    }
  }
  return false;
}

/** Whether `by` attacks a square, that is, could capture there if pins did not matter. */
export function isAttacked(board: Squares, square: number, by: Color): boolean {
  const knight = pieceOf(KNIGHT, by);
  for (const s of KNIGHT_TARGETS[square]!) if (board[s] === knight) return true;
  const pawn = pieceOf(PAWN, by);
  // A pawn attacks this square from where a pawn of the other colour here would attack it.
  for (const s of PAWN_TARGETS[other(by)][square]!) if (board[s] === pawn) return true;
  const king = pieceOf(KING, by);
  for (const s of KING_TARGETS[square]!) if (board[s] === king) return true;
  const queen = pieceOf(QUEEN, by);
  return (
    sliderOn(board, STRAIGHT_LINES[square]!, pieceOf(ROOK, by), queen) ||
    sliderOn(board, DIAGONAL_LINES[square]!, pieceOf(BISHOP, by), queen)
  );
}

/** Whether the side to move is in check. */
export function inCheck(p: Position): boolean {
  return isAttacked(p.board, p.board.indexOf(pieceOf(KING, p.turn)), other(p.turn));
}

/** Of a skipped square, the square of the pawn that skipped it: e3 and e4, d6 and d5. */
function skipperOf(ep: number): number {
  return ep ^ 8;
}

/** Plays a move on a board, without asking whether it is legal. */
function movePieces(board: number[], move: number, ep: number): void {
  const from = fromOf(move);
  const to = toOf(move);
  const piece = board[from]!;
  const promotion = promotionOf(move);
  board[from] = EMPTY;
  board[to] = promotion === 0 ? piece : pieceOf(promotion, colorOf(piece));
  if (kindOf(piece) === PAWN && to === ep) board[skipperOf(ep)] = EMPTY;
  if (kindOf(piece) === KING && to - from === 2) {
    board[to - 1] = board[to + 1]!;
    board[to + 1] = EMPTY;
  } else if (kindOf(piece) === KING && from - to === 2) {
    board[to + 1] = board[to - 2]!;
    board[to - 2] = EMPTY;
  }
}

/** Whether a move leaves the own king safe. The board is as before when this returns. */
function isSafe(board: number[], move: number, ep: number, king: number): boolean {
  const from = fromOf(move);
  const to = toOf(move);
  const piece = board[from]!;
  const taken = board[to]!;
  const color = colorOf(piece);
  movePieces(board, move, ep);
  const safe = !isAttacked(board, from === king ? to : king, other(color));
  board[from] = piece;
  board[to] = taken;
  if (kindOf(piece) === PAWN && to === ep) board[skipperOf(ep)] = pieceOf(PAWN, other(color));
  if (kindOf(piece) === KING && to - from === 2) {
    board[to + 1] = board[to - 1]!;
    board[to - 1] = EMPTY;
  } else if (kindOf(piece) === KING && from - to === 2) {
    board[to - 2] = board[to + 1]!;
    board[to + 1] = EMPTY;
  }
  return safe;
}

/** `square` if a pawn of the side to move next can legally capture there, else -1. See Position.ep. */
export function usableEp(position: Squares, square: number, skippedBy: Color): number {
  const taker = other(skippedBy);
  const pawn = pieceOf(PAWN, taker);
  for (const from of PAWN_TARGETS[skippedBy][square]!) {
    if (position[from] !== pawn) continue;
    if (isSafe(position.slice(), moveOf(from, square), square, position.indexOf(pieceOf(KING, taker)))) return square;
  }
  return -1;
}

/** Every move that fits the way the piece moves, whether or not the own king is safe after it. */
function candidates(p: Position): number[] {
  const { board, turn } = p;
  const moves: number[] = [];
  const canLand = (to: number) => board[to] === EMPTY || colorOf(board[to]!) !== turn;

  const slide = (from: number, along: readonly Squares[]) => {
    for (const line of along) {
      for (const to of line) {
        if (canLand(to)) moves.push(moveOf(from, to));
        if (board[to] !== EMPTY) break;
      }
    }
  };

  const pawnTo = (from: number, to: number) => {
    const rank = to >> 3;
    if (rank === 0 || rank === 7) for (const kind of PROMOTIONS) moves.push(moveOf(from, to, kind));
    else moves.push(moveOf(from, to));
  };

  for (let from = 0; from < 64; from++) {
    const piece = board[from]!;
    if (piece === EMPTY || colorOf(piece) !== turn) continue;
    switch (kindOf(piece)) {
      case PAWN: {
        const ahead = turn === WHITE ? 8 : -8;
        if (board[from + ahead] === EMPTY) {
          pawnTo(from, from + ahead);
          const atHome = from >> 3 === (turn === WHITE ? 1 : 6);
          if (atHome && board[from + 2 * ahead] === EMPTY) moves.push(moveOf(from, from + 2 * ahead));
        }
        for (const to of PAWN_TARGETS[turn][from]!) {
          if (to === p.ep || (board[to] !== EMPTY && canLand(to))) pawnTo(from, to);
        }
        break;
      }
      case KNIGHT:
        for (const to of KNIGHT_TARGETS[from]!) if (canLand(to)) moves.push(moveOf(from, to));
        break;
      case BISHOP:
        slide(from, DIAGONAL_LINES[from]!);
        break;
      case ROOK:
        slide(from, STRAIGHT_LINES[from]!);
        break;
      case QUEEN:
        slide(from, ALL_LINES[from]!);
        break;
      case KING:
        for (const to of KING_TARGETS[from]!) if (canLand(to)) moves.push(moveOf(from, to));
        castles(p, from, moves);
        break;
    }
  }
  return moves;
}

/**
 * Castling, except for whether the king is safe where it lands: that is asked of
 * every move. A right implies that king and rook are at home. The rook may be
 * attacked, and may cross an attacked square (b1, b8).
 */
function castles(p: Position, king: number, moves: number[]): void {
  const { board, turn } = p;
  const short = (p.castling & (turn === WHITE ? WHITE_SHORT : BLACK_SHORT)) !== 0 && board[king + 1] === EMPTY && board[king + 2] === EMPTY;
  const long =
    (p.castling & (turn === WHITE ? WHITE_LONG : BLACK_LONG)) !== 0 &&
    board[king - 1] === EMPTY &&
    board[king - 2] === EMPTY &&
    board[king - 3] === EMPTY;
  if (!short && !long) return;
  const enemy = turn === WHITE ? BLACK : WHITE;
  if (isAttacked(board, king, enemy)) return;
  if (short && !isAttacked(board, king + 1, enemy)) moves.push(moveOf(king, king + 2));
  if (long && !isAttacked(board, king - 1, enemy)) moves.push(moveOf(king, king - 2));
}

/** Every legal move, in an order that depends on the position alone. */
export function legalMoves(p: Position): number[] {
  const board = p.board.slice();
  const king = board.indexOf(pieceOf(KING, p.turn));
  return candidates(p).filter((move) => isSafe(board, move, p.ep, king));
}

/** The position after a move, which must be one of `legalMoves(p)`. */
export function applyMove(p: Position, move: number): Position {
  const from = fromOf(move);
  const to = toOf(move);
  const board = p.board.slice();
  movePieces(board, move, p.ep);
  const doubleStep = kindOf(p.board[from]!) === PAWN && (to - from === 16 || from - to === 16);
  return {
    board,
    turn: other(p.turn),
    castling: p.castling & RIGHTS_KEPT[from]! & RIGHTS_KEPT[to]!,
    ep: doubleStep ? usableEp(board, (from + to) >> 1, p.turn) : -1,
  };
}
