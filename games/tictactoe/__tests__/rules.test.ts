import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { tictactoe, type TttState } from '../tictactoe';

const T = tictactoe;

function inputsFor(player: PlayerIndex, code: number): Uint16Array {
  const i = new Uint16Array(2);
  i[player] = code;
  return i;
}

/** Seed whose round starts with `first` to move. */
function seedWithFirst(first: PlayerIndex): number {
  for (let seed = 1; ; seed++) if (T.init(seed).first === first) return seed;
}

/** Play cells in order, each by whoever is to move. */
function play(cells: number[], first: PlayerIndex = 0): TttState {
  let s = T.init(seedWithFirst(first));
  for (const c of cells) {
    const n = T.step(s, inputsFor(s.toMove, c + 1), 0);
    expect(n, `move ${c}`).not.toBe(s);
    s = n;
  }
  return s;
}

describe('tic-tac-toe rules', () => {
  it('both players can be drawn to move first, and first plays X', () => {
    const a = T.init(seedWithFirst(0));
    const b = T.init(seedWithFirst(1));
    expect([a.first, a.toMove, b.first, b.toMove]).toEqual([0, 0, 1, 1]);
    expect(T.render.view(a, 0).myMark).toBe('x');
    expect(T.render.view(a, 1).myMark).toBe('o');
    expect(T.render.view(b, 1).myMark).toBe('x');
  });

  it('every one of the 8 lines wins', () => {
    const lines = [
      [0, 1, 2],
      [3, 4, 5],
      [6, 7, 8],
      [0, 3, 6],
      [1, 4, 7],
      [2, 5, 8],
      [0, 4, 8],
      [2, 4, 6],
    ];
    for (const line of lines) {
      // First player takes the line; second plays two cells off it (two marks can't win).
      const opp = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((c) => !line.includes(c));
      const s = play([line[0]!, opp[0]!, line[1]!, opp[1]!, line[2]!]);
      expect(s.winner, `line ${line}`).toBe(1);
      expect(T.isTerminal(s)).toBe(true);
      expect(T.result(s)).toEqual({ kind: 'win', player: 0 });
      expect(T.render.view(s, 0)).toMatchObject({ outcome: 'won', winLine: line, isMyTurn: false });
      expect(T.render.view(s, 1).outcome).toBe('lost');
    }
  });

  it('the guest wins when it holds a line', () => {
    const s = play([0, 3, 1, 4, 8, 5]);
    expect(T.result(s)).toEqual({ kind: 'win', player: 1 });
  });

  it('a full board with no line is a draw', () => {
    // X O X / X O O / O X X
    const s = play([0, 1, 2, 4, 3, 5, 7, 6, 8]);
    expect(s.winner).toBe(3);
    expect(s.moves).toBe(9);
    expect(T.result(s)).toEqual({ kind: 'draw' });
    expect(T.render.view(s, 0).outcome).toBe('draw');
    expect(T.render.view(s, 0).winLine).toBeNull();
  });

  it('ignores occupied cells, out-of-range codes and the player not to move', () => {
    const s = play([4]); // host took the centre, guest to move
    expect(s.toMove).toBe(1);
    for (const code of [0, 5, 10, 0xffff]) expect(T.step(s, inputsFor(1, code), 0)).toBe(s); // 5 = cell 4, occupied
    expect(T.step(s, inputsFor(0, 1), 0)).toBe(s); // host out of turn
    // Both send: only the player to move counts.
    const both = Uint16Array.of(1, 2);
    const n = T.step(s, both, 0);
    expect(n.board[1]).toBe(2);
    expect(n.board[0]).toBe(0);
  });

  it('step never mutates its arguments', () => {
    const s = Object.freeze(play([4]));
    const before = JSON.stringify(s);
    T.step(s, inputsFor(1, 1), 0);
    expect(JSON.stringify(s)).toBe(before);
  });

  it('views report whose turn it is and the cells', () => {
    const s = play([4, 0], 0);
    expect(T.render.view(s, 0)).toMatchObject({ isMyTurn: true, outcome: 'playing' });
    expect(T.render.view(s, 1).isMyTurn).toBe(false);
    expect(T.render.view(s, 0).cells).toEqual(['o', '', '', '', 'x', '', '', '', '']);
  });

  it('encodes intents as cell + 1 and refuses anything off the board', () => {
    expect(T.encodeInput({ cell: 0 })).toBe(1);
    expect(T.encodeInput({ cell: 8 })).toBe(9);
    for (const cell of [-1, 9, Number.NaN]) expect(T.encodeInput({ cell })).toBe(0);
    expect(T.encodeInput({ cell: 1.5 })).toBe(0); // determinism-ok: UI intent in a test, proves non-integers are refused before reaching the sim
  });

  it('serializes 17 bytes covering board, turn, first, winner, moves, rng', () => {
    const s = play([4, 0], 0);
    const out = new Uint8Array(32);
    expect(T.serialize(s, out)).toBe(17);
    expect(Array.from(out.subarray(0, 13))).toEqual([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 2]);
    const rng = ((out[13]! << 24) | (out[14]! << 16) | (out[15]! << 8) | out[16]!) >>> 0;
    expect(rng).toBe(s.rng);
  });
});
