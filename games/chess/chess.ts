import type { GameModule, GameResult, Inputs, PlayerIndex } from '../../framework/gameModule';
import { putU16, putU32 } from '../../framework/match/bytes';
import { xorshift32 } from '../../framework/sim/xorshift32';
import { BLACK, colorOf, EMPTY, fromOf, KING, pieceOf, toOf, WHITE, type Color } from './board';
import { inCheck, legalMoves } from './moves';
import { sanOf } from './notation';
import { MAX_STATE_BYTES, newGame, play, serialize as serializeRules, winner as ruleWinner, type ChessState, type Status } from './rules';

/**
 * Chess for two phones: the rules (rules.ts), plus what two people settle between
 * them: resigning, agreeing to a draw, and the clock.
 *
 * All of that goes the way of a move, as an input that the host commits, so both
 * phones see it at the same place in the game. Unlike a move, it may come from
 * the player who is not to move.
 *
 * The clock is charged only at an input, with the tick the host has committed it
 * at. It is no deadline in the sense of GameModule.step: the phones reach a tick at
 * different moments, and one that ends a turn by its own clock could refuse a move
 * that the other has already accepted. So running out of time does nothing by
 * itself. From then on every input is refused but FLAG, which ends the round. The
 * host's phone sends it (ui/shell/chessClock.ts).
 */

export const CHESS_ID = 8;
export const CHESS_10_ID = 9;

const TICKS_PER_MINUTE = 60 * 60;

/** Input codes. A move is its own code, and those stay below 0x8000 (`moveOf`). */
const RESIGN = 0xf001;
/** Offers a draw, or accepts the friend's offer. If both offer at once, they agree. */
const DRAW = 0xf002;
const DECLINE = 0xf003;
/** The time of the player to move is up. True or not does not depend on who says it. */
const FLAG = 0xf004;

export type EndReason = Exclude<Status, 'playing'> | 'resign' | 'agreed' | 'time';
/** As they are serialized, from 1. */
const REASONS: readonly EndReason[] = ['checkmate', 'stalemate', 'material', 'fifty', 'repetition', 'resign', 'agreed', 'time'];

export type ChessGameState = {
  readonly rules: ChessState;
  /** Who plays White. Drawn from the seeded PRNG. */
  readonly white: PlayerIndex;
  /** Every move of the round. */
  readonly moves: readonly number[];
  /** The same moves in algebraic notation. They follow from `moves`, so they are not serialized. */
  readonly sans: readonly string[];
  /** Who has a draw offer on the table, or -1. */
  readonly offer: PlayerIndex | -1;
  /** For each player, one more than the number of moves there were at their last offer; 0 if there was none. */
  readonly offeredAt: readonly [number, number];
  /** Ticks each player has left, as of `since`. Both 0 in a game without a clock. */
  readonly left: readonly [number, number];
  /** Tick at which the turn began. 0 in a game without a clock. */
  readonly since: number;
  readonly end: { readonly reason: EndReason; readonly winner: PlayerIndex | null } | null;
  /** xorshift32 state. Carried (and hashed) even though only init draws from it. */
  readonly rng: number;
};

export type ChessIntent =
  | { readonly kind: 'move'; readonly move: number }
  | { readonly kind: 'resign' | 'draw' | 'decline' | 'flag' };

export type ChessView = {
  /** See `Position.board`: a1 first. */
  readonly board: readonly number[];
  readonly myColor: Color;
  readonly isMyTurn: boolean;
  /** What the viewer may play right now, empty on the friend's turn. */
  readonly legal: readonly number[];
  /** The latest move, or -1. */
  readonly last: number;
  /** Square of the king that is in check, or -1. */
  readonly check: number;
  readonly sans: readonly string[];
  readonly offer: '' | 'mine' | 'theirs';
  /** Not twice between two moves, or the friend could be asked over and over. */
  readonly mayOffer: boolean;
  readonly end: { readonly reason: EndReason; readonly outcome: 'won' | 'lost' | 'draw' } | null;
};

/** white · offer + 1 · offeredAt 2 × u16 · left 2 × u32 · since u32 · end reason · winner + 1 · rng u32 · number of moves u16 */
const HEAD_BYTES = 26;
/**
 * No game is longer. Each pawn can move 6 times and 30 pieces can be taken, so the
 * fifty-move rule starts anew at most 126 times.
 */
const MAX_MOVES = 127 * 100;

/** The seat that is to move. */
export function moverOf(s: Readonly<ChessGameState>): PlayerIndex {
  return s.rules.position.turn === WHITE ? s.white : otherSeat(s.white);
}

function otherSeat(p: PlayerIndex): PlayerIndex {
  return p === 0 ? 1 : 0;
}

function colorOfSeat(s: Readonly<ChessGameState>, p: PlayerIndex): Color {
  return p === s.white ? WHITE : BLACK;
}

/** Ticks this player has left at `tick`. A screen asks on every tick, so this allocates nothing. */
export function ticksLeft(s: Readonly<ChessGameState>, player: PlayerIndex, tick: number): number {
  if (s.end !== null || player !== moverOf(s)) return s.left[player];
  // The guest's ticks run a little behind the host's, which `since` comes from.
  return Math.max(0, s.left[player] - Math.max(0, tick - s.since));
}

/** The same for both players, by PlayerIndex. */
export function clockAt(s: Readonly<ChessGameState>, tick: number): readonly [number, number] {
  return [ticksLeft(s, 0, tick), ticksLeft(s, 1, tick)];
}

/** `minutes` for each player, or 0 for a game without a clock. */
function chessGame(id: number, name: string, minutes: number): GameModule<ChessGameState, ChessView, ChessIntent> {
  const timed = minutes > 0;
  const time = minutes * TICKS_PER_MINUTE;

  function init(seed: number): ChessGameState {
    const rng = xorshift32(seed);
    return {
      rules: newGame(),
      white: (rng & 1) as PlayerIndex,
      moves: [],
      sans: [],
      offer: -1,
      offeredAt: [0, 0],
      left: [time, time],
      since: 0,
      end: null,
      rng,
    };
  }

  function step(s: Readonly<ChessGameState>, inputs: Readonly<Inputs>, tick: number): ChessGameState {
    // The framework commits one at a time. A log could hold two, and then the host's comes first.
    return act(act(s, 0, inputs[0]!, tick), 1, inputs[1]!, tick);
  }

  function act(s: ChessGameState, player: PlayerIndex, code: number, tick: number): ChessGameState {
    if (code === 0 || s.end !== null) return s;
    if (isTimeUp(s, tick)) return code === FLAG ? lostOnTime(s) : s;
    switch (code) {
      case RESIGN:
        return { ...s, left: clockAt(s, tick), end: { reason: 'resign', winner: otherSeat(player) } };
      case DRAW:
        if (s.offer === otherSeat(player)) return { ...s, left: clockAt(s, tick), offer: -1, end: { reason: 'agreed', winner: null } };
        return mayOffer(s, player) ? { ...s, offer: player, offeredAt: withSeat(s.offeredAt, player, s.moves.length + 1) } : s;
      case DECLINE:
        return s.offer === otherSeat(player) ? { ...s, offer: -1 } : s;
      case FLAG:
        return s; // not yet
      default:
        return player === moverOf(s) ? moved(s, player, code, tick) : s;
    }
  }

  function isTimeUp(s: ChessGameState, tick: number): boolean {
    return timed && ticksLeft(s, moverOf(s), tick) === 0;
  }

  /** Nobody can mate with a bare king, so then it is a draw (FIDE 6.9). */
  function lostOnTime(s: ChessGameState): ChessGameState {
    const loser = moverOf(s);
    const winner = otherSeat(loser);
    const color = colorOfSeat(s, winner);
    const bare = s.rules.position.board.every((piece) => piece === EMPTY || colorOf(piece) !== color || piece === pieceOf(KING, color));
    return { ...s, left: withSeat(s.left, loser, 0), offer: -1, end: { reason: 'time', winner: bare ? null : winner } };
  }

  function moved(s: ChessGameState, player: PlayerIndex, move: number, tick: number): ChessGameState {
    const piece = s.rules.position.board[fromOf(move)]!;
    // `play` would find out too, but only after it has worked out every legal move.
    if (piece === EMPTY || colorOf(piece) !== s.rules.position.turn) return s;
    const rules = play(s.rules, move);
    if (rules === s.rules) return s;
    const w = ruleWinner(rules);
    return {
      ...s,
      rules,
      moves: [...s.moves, move],
      sans: [...s.sans, sanOf(s.rules, move, rules)],
      // To move is to decline (FIDE 9.1.2.1). One's own offer stays on the table.
      offer: s.offer === player ? player : -1,
      left: timed ? clockAt(s, tick) : s.left,
      since: timed ? tick : 0,
      end: rules.status === 'playing' ? null : { reason: rules.status, winner: w === null ? null : w === WHITE ? s.white : otherSeat(s.white) },
    };
  }

  function result(s: Readonly<ChessGameState>): GameResult | null {
    if (s.end === null) return null;
    return s.end.winner === null ? { kind: 'draw' } : { kind: 'win', player: s.end.winner };
  }

  function serialize(s: Readonly<ChessGameState>, out: Uint8Array): number {
    out[0] = s.white;
    out[1] = s.offer + 1;
    putU16(out, 2, s.offeredAt[0]);
    putU16(out, 4, s.offeredAt[1]);
    putU32(out, 6, s.left[0]);
    putU32(out, 10, s.left[1]);
    putU32(out, 14, s.since);
    out[18] = s.end === null ? 0 : REASONS.indexOf(s.end.reason) + 1;
    out[19] = s.end === null || s.end.winner === null ? 0 : s.end.winner + 1;
    putU32(out, 20, s.rng);
    putU16(out, 24, s.moves.length);
    let at = HEAD_BYTES;
    for (const move of s.moves) {
      putU16(out, at, move);
      at += 2;
    }
    return at + serializeRules(s.rules, out.subarray(at));
  }

  function view(s: Readonly<ChessGameState>, viewer: PlayerIndex): ChessView {
    const { position } = s.rules;
    const isMyTurn = s.end === null && moverOf(s) === viewer;
    return {
      board: position.board,
      myColor: colorOfSeat(s, viewer),
      isMyTurn,
      legal: isMyTurn ? legalMoves(position) : [],
      last: s.moves.length === 0 ? -1 : s.moves[s.moves.length - 1]!,
      check: inCheck(position) ? position.board.indexOf(pieceOf(KING, position.turn)) : -1,
      sans: s.sans,
      offer: s.offer === -1 || s.end !== null ? '' : s.offer === viewer ? 'mine' : 'theirs',
      mayOffer: s.end === null && mayOffer(s, viewer),
      end: s.end && { reason: s.end.reason, outcome: s.end.winner === null ? 'draw' : s.end.winner === viewer ? 'won' : 'lost' },
    };
  }

  return {
    id,
    version: 1,
    name,
    maxStateBytes: HEAD_BYTES + 2 * MAX_MOVES + MAX_STATE_BYTES,
    init,
    step,
    isTerminal: (s) => s.end !== null,
    result,
    serialize,
    encodeInput,
    render: { view },
  };
}

function mayOffer(s: Readonly<ChessGameState>, player: PlayerIndex): boolean {
  return s.offer === -1 && s.offeredAt[player] !== s.moves.length + 1;
}

function withSeat(pair: readonly [number, number], player: PlayerIndex, value: number): readonly [number, number] {
  return player === 0 ? [value, pair[1]] : [pair[0], value];
}

function encodeInput(intent: ChessIntent): number {
  switch (intent.kind) {
    case 'move':
      // From and to always differ, so 0 is no move.
      return Number.isInteger(intent.move) && intent.move > 0 && intent.move < 0x8000 && fromOf(intent.move) !== toOf(intent.move) ? intent.move : 0;
    case 'resign':
      return RESIGN;
    case 'draw':
      return DRAW;
    case 'decline':
      return DECLINE;
    case 'flag':
      return FLAG;
    default:
      return 0;
  }
}

/** Two games and not one with a setting: phones agree on a game by its id, and so on the clock too. */
export const chess = chessGame(CHESS_ID, 'Chess', 0);
export const chess10 = chessGame(CHESS_10_ID, 'Chess, 10 minutes', 10);
/** Seconds each player has, by game id. */
export const CHESS_SECONDS: Readonly<Record<number, number>> = { [CHESS_ID]: 0, [CHESS_10_ID]: 600 };
