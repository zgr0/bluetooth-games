import { BISHOP, EMPTY, fromOf, KING, kindOf, KNIGHT, PAWN, promotionOf, QUEEN, ROOK, toOf } from './board';
import { inCheck, legalMoves } from './moves';
import type { ChessState } from './rules';

/** Moves as chess players write them, and a whole game as other chess programs read it. */

const LETTERS: Readonly<Record<number, string>> = { [KNIGHT]: 'N', [BISHOP]: 'B', [ROOK]: 'R', [QUEEN]: 'Q', [KING]: 'K' };

export function squareName(square: number): string {
  return String.fromCharCode(97 + (square & 7), 49 + (square >> 3));
}

/** Standard algebraic notation (FIDE appendix C, PGN 8.2.3). `after` is the game after `move`, a legal one in `before`. */
export function sanOf(before: ChessState, move: number, after: ChessState): string {
  const { board } = before.position;
  const [from, to] = [fromOf(move), toOf(move)];
  const kind = kindOf(board[from]!);
  const suffix = after.status === 'checkmate' ? '#' : inCheck(after.position) ? '+' : '';
  if (kind === KING && to - from === 2) return `O-O${suffix}`;
  if (kind === KING && from - to === 2) return `O-O-O${suffix}`;
  if (kind === PAWN) {
    // Only a capture changes the file, en passant too.
    const start = (from & 7) === (to & 7) ? '' : `${squareName(from)[0]}x`;
    const promotion = promotionOf(move);
    return `${start}${squareName(to)}${promotion === 0 ? '' : `=${LETTERS[promotion]}`}${suffix}`;
  }
  const takes = board[to] === EMPTY ? '' : 'x';
  return `${LETTERS[kind]}${whichOne(before, from, to)}${takes}${squareName(to)}${suffix}`;
}

/** What tells this piece from others of its kind that could go to the same square: its file, else its rank, else both. */
function whichOne(s: ChessState, from: number, to: number): string {
  const { board } = s.position;
  const others = legalMoves(s.position)
    .filter((m) => toOf(m) === to && fromOf(m) !== from && board[fromOf(m)] === board[from])
    .map(fromOf);
  if (others.length === 0) return '';
  const name = squareName(from);
  if (others.every((o) => (o & 7) !== (from & 7))) return name[0]!;
  if (others.every((o) => o >> 3 !== from >> 3)) return name[1]!;
  return name;
}

/** '1. e4 e5 2. Nf3', in pieces that belong on one line. */
export function movePairs(sans: readonly string[]): string[] {
  const pairs: string[] = [];
  for (let i = 0; i < sans.length; i += 2) pairs.push(`${(i >> 1) + 1}. ${sans.slice(i, i + 2).join(' ')}`);
  return pairs;
}

export type PgnGame = {
  readonly white: string;
  readonly black: string;
  /** 'YYYY.MM.DD' */
  readonly date: string;
  readonly sans: readonly string[];
  readonly result: '1-0' | '0-1' | '1/2-1/2' | '*';
  /** Seconds for each side, 0 without a clock. */
  readonly seconds: number;
};

/** Longest line that the PGN export format allows. */
const LINE = 79;

export function pgnOf(g: PgnGame): string {
  // Names come from the players, so they may hold anything, and a tag is one line.
  const tag = (name: string, value: string) =>
    `[${name} "${value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/[\\"]/g, (c) => `\\${c}`)}"]`;
  const tags = [
    tag('Event', 'Bluetooth Games'),
    tag('Site', '?'),
    tag('Date', g.date),
    tag('Round', '-'),
    tag('White', g.white),
    tag('Black', g.black),
    tag('Result', g.result),
    tag('TimeControl', g.seconds === 0 ? '-' : String(g.seconds)),
  ];
  const lines = [''];
  for (const token of [...movePairs(g.sans).join(' ').split(' '), g.result]) {
    if (token === '') continue;
    const last = lines[lines.length - 1]!;
    if (last === '') lines[lines.length - 1] = token;
    else if (last.length + 1 + token.length <= LINE) lines[lines.length - 1] = `${last} ${token}`;
    else lines.push(token);
  }
  return `${tags.join('\n')}\n\n${lines.join('\n')}\n`;
}
