/**
 * How a chess position and a move are written down. No rules here: those are in
 * moves.ts (how the pieces move) and rules.ts (how a game ends).
 */

export type Color = 0 | 1;
export const WHITE = 0;
export const BLACK = 1;

/** The kinds of piece. A piece on the board is its kind, plus 8 if it is black. */
export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

export const EMPTY = 0;

export function pieceOf(kind: number, color: Color): number {
  return kind | (color << 3);
}

export function kindOf(piece: number): number {
  return piece & 7;
}

/** Of a piece, not of an empty square. */
export function colorOf(piece: number): Color {
  return (piece >> 3) as Color;
}

export function other(color: Color): Color {
  return color === WHITE ? BLACK : WHITE;
}

/** Castling rights, as bits. A right is lost for good once its king or rook has moved, or the rook is gone. */
export const WHITE_SHORT = 1;
export const WHITE_LONG = 2;
export const BLACK_SHORT = 4;
export const BLACK_LONG = 8;

/**
 * All that decides which moves are possible, and so also what makes two positions
 * the same one for the threefold repetition.
 *
 * Squares are 0..63, rank by rank from White's side: a1 = 0, h1 = 7, a8 = 56.
 */
export type Position = {
  readonly board: readonly number[];
  readonly turn: Color;
  readonly castling: number;
  /**
   * The square a pawn has just skipped, or -1. Only if a pawn can legally capture
   * there: FIDE 9.2 tells positions apart by the moves they allow, so a skipped
   * square that is of no use to anybody must not make a position look new.
   */
  readonly ep: number;
};

/**
 * A move is one integer: from | to << 6 | promotion << 12, where promotion is the
 * kind of the new piece or 0. Castling is the king's step of two squares. At most
 * 15 bits and never 0, because from and to differ, so it can be sent as an input
 * code as it is.
 */
export function moveOf(from: number, to: number, promotion = 0): number {
  return from | (to << 6) | (promotion << 12);
}

export function fromOf(move: number): number {
  return move & 63;
}

export function toOf(move: number): number {
  return (move >> 6) & 63;
}

export function promotionOf(move: number): number {
  return move >> 12;
}

const BACK_RANK = [ROOK, KNIGHT, BISHOP, QUEEN, KING, BISHOP, KNIGHT, ROOK];

export const START_POSITION: Position = Object.freeze({
  board: Object.freeze([
    ...BACK_RANK.map((kind) => pieceOf(kind, WHITE)),
    ...BACK_RANK.map(() => pieceOf(PAWN, WHITE)),
    ...Array.from({ length: 32 }, () => EMPTY),
    ...BACK_RANK.map(() => pieceOf(PAWN, BLACK)),
    ...BACK_RANK.map((kind) => pieceOf(kind, BLACK)),
  ]),
  turn: WHITE,
  castling: WHITE_SHORT | WHITE_LONG | BLACK_SHORT | BLACK_LONG,
  ep: -1,
});
