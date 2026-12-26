import type { GameModule, GameResult, Inputs, PlayerIndex } from '../../framework/gameModule';
import { xorshift32 } from '../../framework/sim/xorshift32';

/**
 * Tic-tac-toe. The rules are trivial on purpose: this module exists to prove
 * the framework and protocol, so any desync found while playing it is a
 * framework/protocol bug, not a rules bug.
 */

/** 0 = empty, 1 = host's mark, 2 = guest's mark (player index + 1). */
export type Cell = 0 | 1 | 2;

/** 0 = running, 1 = host won, 2 = guest won, 3 = draw. */
export type Winner = 0 | 1 | 2 | 3;

export type TttState = {
  readonly board: readonly Cell[];
  readonly toMove: PlayerIndex;
  /** Who moved first this round (plays X). Drawn from the seeded PRNG. */
  readonly first: PlayerIndex;
  readonly winner: Winner;
  readonly moves: number;
  /** xorshift32 state. Carried (and hashed) even though only init draws from it. */
  readonly rng: number;
};

export type TttIntent = { readonly cell: number };

export type Mark = 'x' | 'o' | '';

export type TttView = {
  readonly cells: readonly Mark[];
  readonly myMark: 'x' | 'o';
  readonly isMyTurn: boolean;
  /** Cell indices of the winning line, or null. */
  readonly winLine: readonly number[] | null;
  readonly outcome: 'playing' | 'won' | 'lost' | 'draw';
};

export const TICTACTOE_ID = 1;
export const STATE_BYTES = 17;

/** Fixed order: the first line found decides `winLine`, so the order is part of the rules. */
const LINES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

const EMPTY_BOARD: readonly Cell[] = Object.freeze([0, 0, 0, 0, 0, 0, 0, 0, 0]);

function findLine(board: readonly Cell[]): readonly [number, number, number] | null {
  for (const line of LINES) {
    const c = board[line[0]]!;
    if (c !== 0 && c === board[line[1]] && c === board[line[2]]) return line;
  }
  return null;
}

function init(seed: number): TttState {
  const rng = xorshift32(seed);
  return { board: EMPTY_BOARD, toMove: (rng & 1) as PlayerIndex, first: (rng & 1) as PlayerIndex, winner: 0, moves: 0, rng };
}

/** Input code: cell + 1 (1..9). Only the player to move is listened to. */
function step(s: Readonly<TttState>, inputs: Readonly<Inputs>): TttState {
  if (s.winner !== 0) return s;
  const input = inputs[s.toMove]!;
  if (input < 1 || input > 9) return s;
  const cell = input - 1;
  if (s.board[cell] !== 0) return s;

  const board = s.board.slice();
  board[cell] = (s.toMove + 1) as Cell;
  const moves = s.moves + 1;
  let winner: Winner = 0;
  const line = findLine(board);
  if (line) winner = board[line[0]] as Winner;
  else if (moves === 9) winner = 3;
  return { board, toMove: (1 - s.toMove) as PlayerIndex, first: s.first, winner, moves, rng: s.rng };
}

function result(s: Readonly<TttState>): GameResult | null {
  if (s.winner === 0) return null;
  if (s.winner === 3) return { kind: 'draw' };
  return { kind: 'win', player: (s.winner - 1) as PlayerIndex };
}

function serialize(s: Readonly<TttState>, out: Uint8Array): number {
  for (let i = 0; i < 9; i++) out[i] = s.board[i]!;
  out[9] = s.toMove;
  out[10] = s.first;
  out[11] = s.winner;
  out[12] = s.moves;
  out[13] = s.rng >>> 24;
  out[14] = (s.rng >>> 16) & 0xff;
  out[15] = (s.rng >>> 8) & 0xff;
  out[16] = s.rng & 0xff;
  return STATE_BYTES;
}

function view(s: Readonly<TttState>, viewer: PlayerIndex): TttView {
  const markOf = (c: Cell): Mark => (c === 0 ? '' : c - 1 === s.first ? 'x' : 'o');
  const line = findLine(s.board);
  let outcome: TttView['outcome'] = 'playing';
  if (s.winner === 3) outcome = 'draw';
  else if (s.winner !== 0) outcome = s.winner - 1 === viewer ? 'won' : 'lost';
  return {
    cells: s.board.map(markOf),
    myMark: viewer === s.first ? 'x' : 'o',
    isMyTurn: s.winner === 0 && s.toMove === viewer,
    winLine: line ? [line[0], line[1], line[2]] : null,
    outcome,
  };
}

export const tictactoe: GameModule<TttState, TttView, TttIntent> = {
  id: TICTACTOE_ID,
  version: 1,
  name: 'Tic-tac-toe',
  maxStateBytes: STATE_BYTES,
  init,
  step,
  isTerminal: (s) => s.winner !== 0,
  result,
  serialize,
  encodeInput: (intent) => (Number.isInteger(intent.cell) && intent.cell >= 0 && intent.cell < 9 ? intent.cell + 1 : 0),
  render: { view },
};
