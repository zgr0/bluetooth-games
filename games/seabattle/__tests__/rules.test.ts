import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { answerInput } from '../../../framework/sim/privateGame';
import { CELLS, cellsOf, SHIPS, type Fleet } from '../fleet';
import { Answer, seabattle } from '../seabattle';
import { seaMatch } from './seaMatch';

/** Every ship on its own row, from the left edge: rows 0, 2, 4, 6, 8. */
const ROWS: Fleet = [0, 20, 40, 60, 80].map((cell) => ({ cell, down: false }));
const EMPTY = 95;

/** Seeds by who begins. */
const HOST_FIRST = [1, 2, 3, 4, 5, 6, 7, 8].find((s) => seabattle.init(s).game.turn === 0)!;
const GUEST_FIRST = [1, 2, 3, 4, 5, 6, 7, 8].find((s) => seabattle.init(s).game.turn === 1)!;

const match = (seed = HOST_FIRST) => seaMatch(seed, [ROWS, ROWS]);

describe('turns', () => {
  it('the seed says who begins', () => {
    expect(match(HOST_FIRST).view(0).isMyTurn).toBe(true);
    expect(match(HOST_FIRST).view(1).isMyTurn).toBe(false);
    expect(match(GUEST_FIRST).view(1).isMyTurn).toBe(true);
  });

  it('a miss passes the turn, a hit and a sunk ship keep it', () => {
    const m = match();
    expect(m.shoot(0, 80)).toBe(Answer.HIT);
    expect(m.view(0).isMyTurn).toBe(true);
    expect(m.shoot(0, 81)).toBe(Answer.SUNK);
    expect(m.view(0).isMyTurn).toBe(true);
    expect(m.shoot(0, EMPTY)).toBe(Answer.MISS);
    expect(m.view(0).isMyTurn).toBe(false);
    expect(m.view(1).isMyTurn).toBe(true);
  });

  it('only the player whose turn it is can shoot, once at each square, one shot at a time', () => {
    const m = match();
    expect(m.shoot(1, 0)).toBeNull();
    expect(m.shoot(0, 0)).toBe(Answer.HIT);
    expect(m.shoot(0, 0)).toBeNull();
    expect(m.put(0, 2)).toBe(true);
    expect(m.view(0)).toMatchObject({ isMyTurn: true, open: 1 }); // still, while the answer is on its way
    expect(m.put(0, 3)).toBe(false);
    expect(m.put(1, answerInput(Answer.HIT))).toBe(true);
    expect(m.view(0).open).toBe(-1);
  });

  it('a shot outside the board is no input', () => {
    for (const cell of [-1, CELLS, 0.5, NaN]) expect(seabattle.encodeInput({ cell })).toBe(0);
    expect(match().put(0, CELLS + 1)).toBe(false);
  });
});

describe('answers', () => {
  it('a ship is sunk by its last square, in whatever order', () => {
    const m = match();
    expect([44, 42, 40, 41].map((c) => m.shoot(0, c))).toEqual([Answer.MISS, null, null, null]);
    m.shoot(1, EMPTY);
    expect([42, 40, 41].map((c) => m.shoot(0, c))).toEqual([Answer.HIT, Answer.HIT, Answer.SUNK]);
  });

  it('hits on one ship do not sink another', () => {
    const m = match();
    for (const c of [0, 20, 40, 60, 80]) expect(m.shoot(0, c)).toBe(Answer.HIT);
    expect(m.shoot(0, 81)).toBe(Answer.SUNK);
  });

  it('a nonsense answer counts as a miss', () => {
    const m = match();
    m.shoot(0, 0, 77);
    expect(m.view(0).target[0]).toBe('miss');
    expect(m.view(1).isMyTurn).toBe(true);
  });
});

describe('the end', () => {
  it('all five ships sunk wins, for either player', () => {
    for (const [seed, winner] of [[HOST_FIRST, 0], [GUEST_FIRST, 1]] as [number, PlayerIndex][]) {
      const m = match(seed);
      for (let i = 0; i < SHIPS.length; i++) {
        for (const c of cellsOf(ROWS, i)) {
          expect(seabattle.isTerminal(m.state())).toBe(false);
          expect(seabattle.result(m.state())).toBeNull();
          m.shoot(winner, c);
        }
      }
      expect(seabattle.result(m.state())).toEqual({ kind: 'win', player: winner });
      expect(m.view(0).isMyTurn || m.view(1).isMyTurn).toBe(false);
      expect(m.shoot(winner, EMPTY)).toBeNull();
    }
  });

  // An honest friend has said "sunk" five times before that.
  it.each([
    ['never says sunk', Answer.HIT],
    ['denies every hit', Answer.MISS],
  ])('against a friend who %s, the round still ends: with the last square, for whoever shot at all of them', (_, lie) => {
    const m = match();
    let shots = 0;
    for (let c = 0; c < CELLS && !seabattle.isTerminal(m.state()); c++) {
      for (const p of m.state().game.turn === 0 ? ([0, 1] as const) : ([1, 0] as const)) {
        if (seabattle.isTerminal(m.state())) break;
        if (m.shoot(p, c, lie) !== null) shots++;
      }
    }
    // Hits keep the turn, so with those only the host ever shoots.
    expect(shots).toBe(lie === Answer.HIT ? CELLS : 2 * CELLS - 1);
    expect(seabattle.result(m.state())).toEqual({ kind: 'win', player: 0 });
  });
});

describe('the view', () => {
  it('marks a sunk ship as a whole, and the squares around it as water', () => {
    const m = match();
    m.shoot(0, 80);
    expect(m.view(0).target[80]).toBe('hit');
    expect(m.view(0).afloat).toEqual([5, 4, 3, 3, 2]);
    m.shoot(0, 81);
    const { target, afloat } = m.view(0);
    const squares = (what: string) => target.flatMap((t, c) => (t === what ? [c] : []));
    expect(squares('sunk')).toEqual([80, 81]);
    expect(squares('water')).toEqual([70, 71, 72, 82, 90, 91, 92]);
    expect(squares('hit')).toEqual([]);
    expect(afloat).toEqual([5, 4, 3, 3]);
  });

  it('water is a hint and no rule: one may still shoot there', () => {
    const m = match();
    m.shoot(0, 80);
    m.shoot(0, 81);
    expect(m.shoot(0, 82)).toBe(Answer.MISS);
    expect(m.view(0).target[82]).toBe('miss');
  });

  it('shows the viewer’s own fleet with the friend’s shots, and the last shot to both', () => {
    const m = match();
    m.shoot(0, 80);
    expect(m.view(1)).toMatchObject({ fleet: ROWS, last: { mine: false, cell: 80 }, hits: 0 });
    expect(m.view(1).own[80]).toBe('hit');
    expect(m.view(0)).toMatchObject({ last: { mine: true, cell: 80 }, hits: 1 });
    expect(m.view(0).own.every((x) => x === '')).toBe(true);
  });

  it('knows nothing of the friend’s fleet but the answers', () => {
    const other: Fleet = ROWS.map((s) => ({ ...s, cell: s.cell + 10 }));
    const [a, b] = [seaMatch(HOST_FIRST, [ROWS, ROWS]), seaMatch(HOST_FIRST, [ROWS, other])];
    for (const m of [a, b]) m.shoot(0, 95);
    expect(a.view(0)).toEqual(b.view(0));
  });

  it('survives answers that make no sense together', () => {
    const m = match();
    // "Sunk", each time, on one long row and on single squares.
    for (const c of [0, 1, 2, 55]) m.shoot(0, c, Answer.SUNK);
    expect(m.view(0).target[55]).toBe('sunk');
    expect(m.view(0).afloat.length).toBeLessThan(5);
  });
});
