import type { PlayerIndex, QaEntry } from '../../framework/gameModule';
import { privateGame, type PrivateState } from '../../framework/sim/privateGame';
import { xorshift32 } from '../../framework/sim/xorshift32';
import { CELLS, cellsOf, decodeFleet, encodeFleet, FLEET_BYTES, isLegalFleet, shipAt, SHIPS, SIDE, type Fleet } from './fleet';

/**
 * Sea Battle. Each player hides the same five ships, which may not touch. A shot
 * is a question to the friend's phone, which answers by itself. Whoever hits
 * shoots again, and whoever has sunk all five ships wins.
 */

export const SEABATTLE_ID = 3;

export const Answer = { MISS: 0, HIT: 1, SUNK: 2 } as const;

/** What a player knows of a square of the friend's: 0 = nothing, else the answer + 1. */
type Shot = 0 | 1 | 2 | 3;
const [NOTHING, WAS_MISS, WAS_HIT, WAS_SUNK] = [0, 1, 2, 3] as const;

export type SeaGame = {
  readonly turn: PlayerIndex;
  /** 0 = running, 1 = host won, 2 = guest won. */
  readonly winner: 0 | 1 | 2;
  /** Ships each player has sunk. */
  readonly sunk: readonly [number, number];
  /** Each player's shots, by cell. */
  readonly shots: readonly [readonly Shot[], readonly Shot[]];
  /** xorshift32 state. Carried (and hashed) even though only init draws from it. */
  readonly rng: number;
};

export type SeaIntent = { readonly cell: number };

/** `water`: not shot at, but next to a sunk ship. Only a hint, because the friend's answers may be lies. */
export type SeaMark = '' | 'miss' | 'hit' | 'sunk' | 'water';

export type SeaView = {
  /** Stays true while the answer to one's own shot is on its way. */
  readonly isMyTurn: boolean;
  /** The friend's waters, by cell. */
  readonly target: readonly SeaMark[];
  /** One's own, with the friend's shots. */
  readonly own: readonly SeaMark[];
  /** One's own ships, null until they are committed. */
  readonly fleet: Fleet | null;
  /** Where one has shot without an answer yet, or -1. */
  readonly open: number;
  readonly last: { readonly mine: boolean; readonly cell: number } | null;
  /** Lengths of the friend's ships that are not sunk yet. */
  readonly afloat: readonly number[];
  /** How many of one's own shots have hit. */
  readonly hits: number;
};

const NO_SHOTS: readonly Shot[] = Object.freeze(Array.from({ length: CELLS }, () => NOTHING));

function answered(g: Readonly<SeaGame>, { asker, question, answer }: QaEntry): SeaGame {
  const sinks = answer === Answer.SUNK;
  const hit = sinks || answer === Answer.HIT;
  const mine = g.shots[asker].slice();
  mine[question - 1] = sinks ? WAS_SUNK : hit ? WAS_HIT : WAS_MISS;
  const shots: SeaGame['shots'] = asker === 0 ? [mine, g.shots[1]] : [g.shots[0], mine];
  const sunk: [number, number] = [g.sunk[0], g.sunk[1]];
  if (sinks) sunk[asker]++;
  // A friend who hides a ship would otherwise leave the round without an end. With
  // true answers the last ship is gone before the last square, so this one is caught.
  const over = sunk[asker] === SHIPS.length || !mine.includes(NOTHING);
  return { turn: hit ? asker : asker === 0 ? 1 : 0, winner: over ? (asker === 0 ? 1 : 2) : 0, sunk, shots, rng: g.rng };
}

function serialize(g: Readonly<SeaGame>, out: Uint8Array): number {
  out.set([g.turn, g.winner, g.sunk[0], g.sunk[1], g.rng >>> 24, (g.rng >>> 16) & 0xff, (g.rng >>> 8) & 0xff, g.rng & 0xff]);
  out.set(g.shots[0], 8);
  out.set(g.shots[1], 8 + CELLS);
  return 8 + 2 * CELLS;
}

/** The squares next to this one, corners included. */
function around(cell: number): number[] {
  const x = cell % SIDE;
  const cells: number[] = [];
  for (const dy of [-SIDE, 0, SIDE]) {
    for (const dx of [-1, 0, 1]) {
      const c = cell + dy + dx;
      if (c !== cell && c >= 0 && c < CELLS && x + dx >= 0 && x + dx < SIDE) cells.push(c);
    }
  }
  return cells;
}

/** The hits that hang together with this one, itself included: with true answers, one ship. */
function shipOf(shots: readonly Shot[], cell: number): readonly number[] {
  const ship = [cell];
  for (let i = 0; i < ship.length; i++) {
    for (const c of around(ship[i]!)) if (shots[c]! >= WAS_HIT && !ship.includes(c)) ship.push(c);
  }
  return ship;
}

function read(shots: readonly Shot[]): { marks: readonly SeaMark[]; afloat: readonly number[] } {
  const marks = shots.map((s): SeaMark => (s === NOTHING ? '' : s === WAS_MISS ? 'miss' : 'hit'));
  const afloat = [...SHIPS];
  shots.forEach((s, cell) => {
    if (s !== WAS_SUNK) return;
    const ship = shipOf(shots, cell);
    for (const c of ship) {
      marks[c] = 'sunk';
      for (const n of around(c)) if (marks[n] === '') marks[n] = 'water';
    }
    const i = afloat.indexOf(ship.length);
    if (i >= 0) afloat.splice(i, 1);
  });
  return { marks, afloat };
}

function view(s: Readonly<PrivateState<SeaGame>>, viewer: PlayerIndex, fleet: Fleet | null): SeaView {
  const { game, pending, log } = s;
  const shots = game.shots[viewer];
  const target = read(shots);
  const last = log.at(-1);
  return {
    isMyTurn: game.winner === 0 && game.turn === viewer,
    target: target.marks,
    own: read(game.shots[viewer === 0 ? 1 : 0]).marks,
    fleet,
    open: pending?.asker === viewer ? pending.question - 1 : -1,
    last: last === undefined ? null : { mine: last.asker === viewer, cell: last.question - 1 },
    afloat: target.afloat,
    hits: shots.filter((x) => x >= WAS_HIT).length,
  };
}

/** Question code: cell + 1 (1..100). */
export const seabattle = privateGame<SeaGame, SeaView, SeaIntent, Fleet>({
  id: SEABATTLE_ID,
  version: 1,
  name: 'Sea Battle',
  maxGameBytes: 8 + 2 * CELLS,
  // One player at all squares, the other at all but one.
  maxQuestions: 2 * CELLS - 1,
  init: (seed) => {
    const rng = xorshift32(seed);
    return { turn: (rng & 1) as PlayerIndex, winner: 0, sunk: [0, 0], shots: [NO_SHOTS, NO_SHOTS], rng };
  },
  canAsk: (g, player, question) => player === g.turn && question <= CELLS && g.shots[player][question - 1] === NOTHING,
  answered,
  isTerminal: (g) => g.winner !== 0,
  result: (g) => (g.winner === 0 ? null : { kind: 'win', player: g.winner === 1 ? 0 : 1 }),
  serialize,
  encodeQuestion: ({ cell }) => (Number.isInteger(cell) && cell >= 0 && cell < CELLS ? cell + 1 : 0),
  view,
  secret: {
    maxBytes: FLEET_BYTES,
    isLegal: isLegalFleet,
    encode: encodeFleet,
    decode: decodeFleet,
    answer: (fleet, question, prior) => {
      const i = shipAt(fleet, question - 1);
      if (i < 0) return Answer.MISS;
      const rest = cellsOf(fleet, i).filter((c) => c !== question - 1 && !prior.some((e) => e.question === c + 1));
      return rest.length === 0 ? Answer.SUNK : Answer.HIT;
    },
  },
});
