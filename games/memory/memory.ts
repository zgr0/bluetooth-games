import type { GameModule, GameResult, Inputs, PlayerIndex } from '../../framework/gameModule';
import { putU32 } from '../../framework/match/bytes';
import { rngInt, xorshift32 } from '../../framework/sim/xorshift32';

/**
 * Card Match. Pairs of cards lie face down, and the players take turns turning
 * two over. A match scores and the same player goes on; a miss passes the turn.
 * More pairs win.
 *
 * The deck is dealt from the round's seed, so both phones know where every card
 * is, and a modified app could show it. That is on purpose: the players sit next
 * to each other, and writing the cards down helps a cheat just as much. `view`
 * leaves out what lies face down, so that no screen shows it by accident.
 */

export const MEMORY_4X4_ID = 4;
export const MEMORY_6X6_ID = 5;

/** How long two cards that do not match stay face up: 1.5 s. */
export const SHOW_TICKS = 90;

/**
 * first, second: which card is turned next.
 * showing: a miss is on the table, and NOBODY may tap until `hideAt`.
 */
export type MemoryPhase = 'first' | 'second' | 'showing' | 'over';
/** As they are serialized. */
const PHASES: readonly MemoryPhase[] = ['first', 'second', 'showing', 'over'];

/** Who has taken a card: 0 = nobody, 1 = host, 2 = guest. */
type Owner = 0 | 1 | 2;

export type MemoryState = {
  /** The picture of every card, by cell. Every number is there twice. */
  readonly deck: readonly number[];
  readonly owner: readonly Owner[];
  readonly phase: MemoryPhase;
  /** While a miss is showing, still the player who missed. */
  readonly turn: PlayerIndex;
  /** Cells of the cards that are face up and not taken, or -1. */
  readonly first: number;
  readonly second: number;
  /** Tick at which a miss is turned back; 0 if there is none. */
  readonly hideAt: number;
  /** Pairs of each player. */
  readonly score: readonly [number, number];
  /** xorshift32 state. Carried (and hashed) even though only init draws from it. */
  readonly rng: number;
};

export type MemoryIntent = { readonly cell: number };

export type MemoryView = {
  /** Cards per row, and rows. */
  readonly side: number;
  /** The picture of every card one can see, by cell; -1 for one that lies face down. */
  readonly faces: readonly number[];
  readonly owners: readonly ('' | 'mine' | 'theirs')[];
  /** Not while a miss is showing. */
  readonly isMyTurn: boolean;
  readonly showing: boolean;
  readonly pairs: number;
  readonly friendPairs: number;
};

/** phase · turn · first + 1 · second + 1 · hideAt u32 · score 2 × u8 · rng u32 */
const HEAD_BYTES = 14;

function memory(id: number, side: number, name: string): GameModule<MemoryState, MemoryView, MemoryIntent> {
  const cells = side * side;
  const nobody: readonly Owner[] = Object.freeze(Array.from({ length: cells }, () => 0 as const));

  function init(seed: number): MemoryState {
    let rng = seed;
    const deck = Array.from({ length: cells }, (_, i) => i >> 1);
    // Fisher-Yates.
    for (let i = cells - 1; i > 0; i--) {
      rng = xorshift32(rng);
      const j = rngInt(rng, i + 1);
      const card = deck[i]!;
      deck[i] = deck[j]!;
      deck[j] = card;
    }
    rng = xorshift32(rng);
    return { deck, owner: nobody, phase: 'first', turn: (rng & 1) as PlayerIndex, first: -1, second: -1, hideAt: 0, score: [0, 0], rng };
  }

  /** Input code: cell + 1. */
  function step(s: Readonly<MemoryState>, inputs: Readonly<Inputs>, tick: number): MemoryState {
    if (s.phase === 'over') return s;
    let now: MemoryState = s;
    if (s.phase === 'showing') {
      if (tick < s.hideAt) return s;
      now = { ...s, phase: 'first', turn: s.turn === 0 ? 1 : 0, first: -1, second: -1, hideAt: 0 };
    }
    const cell = inputs[now.turn]! - 1;
    if (cell < 0 || cell >= cells || now.owner[cell] !== 0 || cell === now.first) return now;
    if (now.phase === 'first') return { ...now, phase: 'second', first: cell };
    if (now.deck[cell] !== now.deck[now.first]) return { ...now, phase: 'showing', second: cell, hideAt: tick + SHOW_TICKS };

    const owner = now.owner.slice();
    owner[cell] = owner[now.first] = now.turn === 0 ? 1 : 2;
    const score: MemoryState['score'] = now.turn === 0 ? [now.score[0] + 1, now.score[1]] : [now.score[0], now.score[1] + 1];
    return { ...now, owner, score, phase: 2 * (score[0] + score[1]) === cells ? 'over' : 'first', first: -1 };
  }

  function result(s: Readonly<MemoryState>): GameResult | null {
    if (s.phase !== 'over') return null;
    const [host, guest] = s.score;
    return host === guest ? { kind: 'draw' } : { kind: 'win', player: host > guest ? 0 : 1 };
  }

  function serialize(s: Readonly<MemoryState>, out: Uint8Array): number {
    out[0] = PHASES.indexOf(s.phase);
    out[1] = s.turn;
    out[2] = s.first + 1;
    out[3] = s.second + 1;
    putU32(out, 4, s.hideAt);
    out[8] = s.score[0];
    out[9] = s.score[1];
    putU32(out, 10, s.rng);
    out.set(s.deck, HEAD_BYTES);
    out.set(s.owner, HEAD_BYTES + cells);
    return HEAD_BYTES + 2 * cells;
  }

  function view(s: Readonly<MemoryState>, viewer: PlayerIndex): MemoryView {
    return {
      side,
      faces: s.deck.map((face, c) => (s.owner[c] !== 0 || c === s.first || c === s.second ? face : -1)),
      owners: s.owner.map((o) => (o === 0 ? '' : o - 1 === viewer ? 'mine' : 'theirs')),
      isMyTurn: (s.phase === 'first' || s.phase === 'second') && s.turn === viewer,
      showing: s.phase === 'showing',
      pairs: s.score[viewer],
      friendPairs: s.score[viewer === 0 ? 1 : 0],
    };
  }

  return {
    id,
    version: 1,
    name,
    maxStateBytes: HEAD_BYTES + 2 * cells,
    init,
    step,
    isTerminal: (s) => s.phase === 'over',
    result,
    serialize,
    encodeInput: ({ cell }) => (Number.isInteger(cell) && cell >= 0 && cell < cells ? cell + 1 : 0),
    render: { view },
  };
}

/** Two games and not one with a setting: phones agree on a game by its id, and so on the size too. */
export const memory4 = memory(MEMORY_4X4_ID, 4, 'Card Match 4×4');
export const memory6 = memory(MEMORY_6X6_ID, 6, 'Card Match 6×6');
