import { BISHOP, colorOf, EMPTY, fromOf, KNIGHT, promotionOf, QUEEN, ROOK, toOf, type Color } from '../../games/chess/board';

/** What the player has touched so far, on the way to a move. Squares, or -1. */
export type Pick = {
  readonly from: number;
  /** Where a pawn goes that has to become something else first. */
  readonly to: number;
};

export const NOTHING: Pick = { from: -1, to: -1 };

/** The order of the picker: what nearly everybody wants comes first. */
export const PROMOTIONS: readonly number[] = [QUEEN, ROOK, BISHOP, KNIGHT];

type Board = Readonly<Record<'board' | 'legal', readonly number[]>> & { readonly myColor: Color; readonly isMyTurn: boolean };

/** What is left of `p` on this board: a piece that is not ours, or not to move, is not picked. */
export function pickOn(v: Board, p: Pick): Pick {
  return isMine(v, p.from) ? p : NOTHING;
}

function isMine(v: Board, square: number): boolean {
  const piece = v.board[square] ?? EMPTY;
  return v.isMyTurn && piece !== EMPTY && colorOf(piece) === v.myColor;
}

/** Where the picked piece can go. */
export function targetsOf(v: Board, p: Pick): readonly number[] {
  return v.legal.filter((m) => fromOf(m) === p.from).map(toOf);
}

/** A square was touched: what is picked now, and the move to send, or 0. */
export function touch(v: Board, before: Pick, square: number): { readonly pick: Pick; readonly move: number } {
  const { from } = pickOn(v, before);
  const moves = from < 0 ? [] : v.legal.filter((m) => fromOf(m) === from && toOf(m) === square);
  if (moves.length === 1) return { pick: NOTHING, move: moves[0]! };
  if (moves.length > 1) return { pick: { from, to: square }, move: 0 };
  // The same piece again puts it down.
  const next = square !== from && isMine(v, square) ? { from: square, to: -1 } : NOTHING;
  return { pick: next, move: 0 };
}

/** The move of the picked pawn that turns it into `kind`, or 0. */
export function promote(v: Board, p: Pick, kind: number): number {
  return v.legal.find((m) => fromOf(m) === p.from && toOf(m) === p.to && promotionOf(m) === kind) ?? 0;
}
