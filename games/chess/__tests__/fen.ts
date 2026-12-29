import { BLACK, colorOf, EMPTY, fromOf, kindOf, moveOf, other, pieceOf, promotionOf, toOf, WHITE, type Position } from '../board';
import { usableEp } from '../moves';

/** Positions and moves as text, for tests only. The app never reads or writes FEN. */

const KINDS = ' pnbrqk';
const RIGHTS = 'KQkq';
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export function sq(name: string): number {
  const s = name.charCodeAt(0) - 97 + 8 * (name.charCodeAt(1) - 49);
  if (!/^[a-h][1-8]$/.test(name)) throw new Error(`no such square: ${name}`);
  return s;
}

export function squareName(s: number): string {
  return String.fromCharCode(97 + (s & 7), 49 + (s >> 3));
}

/** 'e2e4', 'a7a8q' */
export function mv(text: string): number {
  return moveOf(sq(text.slice(0, 2)), sq(text.slice(2, 4)), text.length > 4 ? KINDS.indexOf(text[4]!) : 0);
}

export function moveName(move: number): string {
  return squareName(fromOf(move)) + squareName(toOf(move)) + KINDS[promotionOf(move)]!.trim();
}

export type Setup = { readonly position: Position; readonly halfmove: number; readonly fullmove: number };

/** The clocks may be left out, as in the published Kiwipete position. */
export function parseFen(fen: string): Setup {
  const [rows, turnText, rights, ep, halfmove = '0', fullmove = '1'] = fen.split(' ');
  const board = Array.from({ length: 64 }, () => EMPTY);
  const ranks = rows!.split('/');
  if (ranks.length !== 8) throw new Error(`not 8 ranks: ${fen}`);
  ranks.forEach((row, i) => {
    let s = 8 * (7 - i);
    for (const c of row) {
      if (/[1-8]/.test(c)) s += Number(c);
      else {
        const kind = KINDS.indexOf(c.toLowerCase());
        if (kind < 1) throw new Error(`no such piece: ${c}`);
        board[s++] = pieceOf(kind, c === c.toLowerCase() ? BLACK : WHITE);
      }
    }
    if (s !== 8 * (8 - i)) throw new Error(`rank ${8 - i} is not 8 squares: ${fen}`);
  });
  const turn = turnText === 'w' ? WHITE : BLACK;
  let castling = 0;
  for (let i = 0; i < 4; i++) if (rights!.includes(RIGHTS[i]!)) castling |= 1 << i;
  return {
    position: { board, turn, castling, ep: ep === '-' ? -1 : usableEp(board, sq(ep!), other(turn)) },
    halfmove: Number(halfmove),
    fullmove: Number(fullmove),
  };
}

/** The first four fields: equal for two positions exactly if they are the same for a repetition. */
export function fenOf(p: Position): string {
  const rows: string[] = [];
  for (let rank = 7; rank >= 0; rank--) {
    let row = '';
    for (const piece of p.board.slice(8 * rank, 8 * rank + 8)) {
      const c = KINDS[kindOf(piece)]!;
      row += piece === EMPTY ? '1' : colorOf(piece) === WHITE ? c.toUpperCase() : c;
    }
    rows.push(row.replace(/1+/g, (run) => String(run.length)));
  }
  let rights = '';
  for (let i = 0; i < 4; i++) if (p.castling & (1 << i)) rights += RIGHTS[i];
  return `${rows.join('/')} ${p.turn === WHITE ? 'w' : 'b'} ${rights || '-'} ${p.ep < 0 ? '-' : squareName(p.ep)}`;
}
