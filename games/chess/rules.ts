import { putU16 } from '../../framework/match/bytes';
import { BISHOP, EMPTY, fromOf, KING, kindOf, KNIGHT, other, PAWN, START_POSITION, toOf, WHITE, type Color, type Position } from './board';
import { applyMove, inCheck, legalMoves } from './moves';

/**
 * A game of chess from the first move to the last: whose move it is, and when it
 * is over. Only the board decides here; resigning and agreeing to a draw are not
 * moves.
 *
 * The threefold repetition and the fifty-move rule end the game by themselves. In
 * a tournament a player has to claim them (FIDE 9.2, 9.3), which here would take a
 * button that few people know the use of.
 */

/** Everything after `playing` is an end. In this order: a mate with the 100th half-move is a mate. */
const STATUSES = ['playing', 'checkmate', 'stalemate', 'material', 'fifty', 'repetition'] as const;
export type Status = (typeof STATUSES)[number];

/** Half-moves without a capture or a pawn move after which the game is a draw. */
const FIFTY_MOVES = 100;

export type ChessState = {
  readonly position: Position;
  /** Half-moves since the last capture or pawn move. */
  readonly halfmove: number;
  /** Starts at 1, and goes up after every move of Black. */
  readonly fullmove: number;
  /**
   * The moves since the last one that cannot be taken back: a capture, a pawn move,
   * or one that changed what castling or en passant allows. No earlier position can
   * come again, and all later ones differ only in where the pieces stand. So these
   * moves are all it takes to count repetitions, and never more than 100.
   */
  readonly history: readonly number[];
  readonly status: Status;
};

/** 64 squares · turn · castling · en passant + 1 · halfmove · fullmove u16 · status · history: length, then u16 each */
const HEAD_BYTES = 72;
export const MAX_STATE_BYTES = HEAD_BYTES + 2 * FIFTY_MOVES;

/** Neither side can ever mate: at most one knight or bishop, or only bishops that all stand on one colour. */
function isMaterialInsufficient(board: readonly number[]): boolean {
  let knights = 0;
  /** Bishops on dark and on light squares. */
  const bishops = [0, 0];
  for (let s = 0; s < 64; s++) {
    const kind = kindOf(board[s]!);
    if (kind === EMPTY || kind === KING) continue;
    if (kind === KNIGHT) knights++;
    else if (kind === BISHOP) bishops[((s >> 3) + s) & 1]!++;
    else return false;
  }
  if (knights === 0) return bishops[0] === 0 || bishops[1] === 0;
  return knights === 1 && bishops[0] === 0 && bishops[1] === 0;
}

/**
 * Whether the position is there for the third time. Goes back move by move and
 * compares the boards themselves, not hashes of them: two different positions
 * with the same hash would end a game that is not over.
 */
function isThirdTime(position: Position, history: readonly number[]): boolean {
  const board = position.board.slice();
  let times = 1;
  for (let back = 1; back <= history.length; back++) {
    const move = history[history.length - back]!;
    board[fromOf(move)] = board[toOf(move)]!;
    board[toOf(move)] = EMPTY;
    // After an odd number of moves the other side is to move.
    if ((back & 1) === 0 && board.every((piece, s) => piece === position.board[s]) && ++times === 3) return true;
  }
  return false;
}

function statusOf(position: Position, halfmove: number, history: readonly number[]): Status {
  if (legalMoves(position).length === 0) return inCheck(position) ? 'checkmate' : 'stalemate';
  if (isMaterialInsufficient(position.board)) return 'material';
  if (halfmove >= FIFTY_MOVES) return 'fifty';
  return isThirdTime(position, history) ? 'repetition' : 'playing';
}

/** A game that starts in the middle. What came before does not count for the repetition. */
export function gameFrom(position: Position, halfmove: number, fullmove: number): ChessState {
  return { position, halfmove, fullmove, history: [], status: statusOf(position, halfmove, []) };
}

export function newGame(): ChessState {
  return gameFrom(START_POSITION, 0, 1);
}

/**
 * The game after a move of the side to move (see `moveOf`). The IDENTICAL state if
 * the move is illegal or the game is over, as GameModule.step wants it.
 */
export function play(s: ChessState, move: number): ChessState {
  const p = s.position;
  if (s.status !== 'playing' || !legalMoves(p).includes(move)) return s;

  const position = applyMove(p, move);
  // En passant is a pawn move, so a look at the target square is enough for captures.
  const resets = kindOf(p.board[fromOf(move)]!) === PAWN || p.board[toOf(move)] !== EMPTY;
  const halfmove = resets ? 0 : s.halfmove + 1;
  const history = resets || position.castling !== p.castling || p.ep !== -1 ? [] : [...s.history, move];
  return {
    position,
    halfmove,
    fullmove: p.turn === WHITE ? s.fullmove : s.fullmove + 1,
    history,
    status: statusOf(position, halfmove, history),
  };
}

/** Null while the game goes on, and after a draw. */
export function winner(s: ChessState): Color | null {
  return s.status === 'checkmate' ? other(s.position.turn) : null;
}

/** Canonical bytes of the whole state, for the state hash. At most MAX_STATE_BYTES. */
export function serialize(s: ChessState, out: Uint8Array): number {
  const { board, turn, castling, ep } = s.position;
  out.set(board, 0);
  out[64] = turn;
  out[65] = castling;
  out[66] = ep + 1;
  out[67] = s.halfmove;
  putU16(out, 68, s.fullmove);
  out[70] = STATUSES.indexOf(s.status);
  out[71] = s.history.length;
  for (let i = 0; i < s.history.length; i++) putU16(out, HEAD_BYTES + 2 * i, s.history[i]!);
  return HEAD_BYTES + 2 * s.history.length;
}
