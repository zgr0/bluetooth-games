import { describe, expect, it } from 'vitest';

import { BLACK, KNIGHT, QUEEN, WHITE, type Color } from '../../games/chess/board';
import { CHESS_10_ID, CHESS_ID, type ChessView } from '../../games/chess/chess';
import { legalMoves } from '../../games/chess/moves';
import { fenOf, mv, parseFen, sq } from '../../games/chess/__tests__/fen';
import { PIECE_ART } from '../games/chessArt';
import { clockText, endText, pgnFor } from '../games/chessText';
import { NOTHING, pickOn, promote, PROMOTIONS, targetsOf, touch } from '../games/chessTouch';
import { strings } from '../i18n/strings';

function board(fen: string, myColor: Color = WHITE): ChessView {
  const { position } = parseFen(fen);
  const isMyTurn = position.turn === myColor;
  return {
    board: position.board, myColor, isMyTurn, legal: isMyTurn ? legalMoves(position) : [],
    last: -1, check: -1, sans: [], offer: '', mayOffer: true, end: null,
  };
}
const START = board('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
const picked = (from: string) => ({ from: sq(from), to: -1 });

describe('touching the board', () => {
  it('a piece, then one of its squares, is a move', () => {
    const one = touch(START, NOTHING, sq('g1'));
    expect(one).toEqual({ pick: picked('g1'), move: 0 });
    expect([...targetsOf(START, one.pick)].sort((a, b) => a - b)).toEqual([sq('f3'), sq('h3')]);
    expect(touch(START, one.pick, sq('f3'))).toEqual({ pick: NOTHING, move: mv('g1f3') });
  });

  it('another piece of ours is picked instead, the same one is put down, and so is it by any other square', () => {
    expect(touch(START, picked('g1'), sq('e2'))).toEqual({ pick: picked('e2'), move: 0 });
    for (const square of ['g1', 'g5', 'e7']) expect(touch(START, picked('g1'), sq(square)), square).toEqual({ pick: NOTHING, move: 0 });
  });

  it('nothing can be picked but our own pieces on our own turn', () => {
    for (const square of ['e7', 'e4']) expect(touch(START, NOTHING, sq(square))).toEqual({ pick: NOTHING, move: 0 });
    const theirs = board(fenOf(parseFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1').position), BLACK);
    expect(touch(theirs, NOTHING, sq('e7'))).toEqual({ pick: NOTHING, move: 0 });
    // What was picked before the turn changed.
    expect(pickOn(theirs, picked('e7'))).toEqual(NOTHING);
    expect(pickOn(board('4k3/8/8/8/8/8/8/4K3 w - - 0 1'), picked('g1'))).toEqual(NOTHING);
  });

  it('castling is a move of the king', () => {
    const v = board('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
    expect(targetsOf(v, picked('e1'))).toEqual(expect.arrayContaining([sq('g1'), sq('c1')]));
    expect(touch(v, picked('e1'), sq('g1')).move).toBe(mv('e1g1'));
  });

  it('a pawn on its last step waits for the picker, and each choice there is another move', () => {
    const v = board('1n5k/P7/8/8/8/8/8/K7 w - - 0 1');
    for (const to of ['a8', 'b8']) {
      const { pick, move } = touch(v, picked('a7'), sq(to));
      expect({ pick, move }).toEqual({ pick: { from: sq('a7'), to: sq(to) }, move: 0 });
      expect(PROMOTIONS.map((kind) => promote(v, pick, kind))).toEqual(['q', 'r', 'b', 'n'].map((k) => mv(`a7${to}${k}`)));
      // Touching elsewhere leaves the picker.
      expect(touch(v, pick, sq('h1'))).toEqual({ pick: NOTHING, move: 0 });
    }
    expect(promote(v, NOTHING, QUEEN)).toBe(0);
  });
});

describe('texts', () => {
  it('the clock', () => {
    expect([600, 599, 65, 60, 9, 0].map(clockText)).toEqual(['10:00', '9:59', '1:05', '1:00', '0:09', '0:00']);
  });

  it.each(['en', 'tr'] as const)('every end has a text, and winner and loser are not told the same of a resignation or the time: %s', (lang) => {
    const s = strings(lang);
    const reasons = ['checkmate', 'stalemate', 'material', 'fifty', 'repetition', 'agreed'] as const;
    const texts = reasons.map((reason) => endText({ reason, outcome: 'draw' }, s));
    for (const reason of ['resign', 'time'] as const) for (const outcome of ['won', 'lost'] as const) texts.push(endText({ reason, outcome }, s));
    texts.push(endText({ reason: 'time', outcome: 'draw' }, s));
    expect(texts.every((t) => t.length > 0)).toBe(true);
    expect(new Set(texts).size).toBe(texts.length);
  });

  const day = new Date(2026, 0, 5, 23, 59);
  it.each([
    [WHITE, 'won', '1-0'],
    [WHITE, 'lost', '0-1'],
    [BLACK, 'won', '0-1'],
    [BLACK, 'lost', '1-0'],
    [BLACK, 'draw', '1/2-1/2'],
  ] as const)('PGN of a game that colour %i has %s', (myColor, outcome, result) => {
    const text = pgnFor({ ...START, myColor, sans: ['e4'], end: { reason: 'resign', outcome } }, CHESS_10_ID, 'Me', 'Friend', day);
    expect(text).toContain(`[White "${myColor === WHITE ? 'Me' : 'Friend'}"]\n[Black "${myColor === WHITE ? 'Friend' : 'Me'}"]\n[Result "${result}"]\n[TimeControl "600"]`);
    expect(text).toContain('[Date "2026.01.05"]');
    expect(text.endsWith(`\n1. e4 ${result}\n`)).toBe(true);
  });

  it('PGN of a game that is still going on', () => {
    expect(pgnFor({ ...START, sans: ['e4'] }, CHESS_ID, 'Me', 'Friend', day)).toContain('[Result "*"]\n[TimeControl "-"]');
  });
});

it('every kind of piece has a picture that stays in its square', () => {
  for (let kind = 1; kind <= 6; kind++) {
    const { body, detail } = PIECE_ART[kind]!;
    for (const n of `${body} ${detail}`.match(/-?\d+(\.\d+)?/g)!.map(Number)) expect(n >= 0 && n <= 100, `${kind}: ${n}`).toBe(true);
  }
  expect(PIECE_ART[KNIGHT]).toBeDefined();
});
