import type { PlayerIndex, SecretRules } from '../gameModule';
import { privateGame } from '../sim/privateGame';
import { xorshift32 } from '../sim/xorshift32';

// The private-state machinery is tested with a tiny game of its own, as the turn
// loop is with Nim. Each player hides two cats in 8 boxes. The players take turns
// asking "is there a cat in box n?". Whoever has found both first wins.

export const BOXES = 8;

/** One entry per box: 1 = a cat is in it. Two cats is legal. */
export type Hidden = readonly number[];

/** `LAST` depends on the answers before it. That makes it worth lying about, and checking. */
export const Answer = { NO: 0, CAT: 1, LAST: 2 } as const;

type Game = {
  readonly turn: PlayerIndex;
  /** Bit n: this player has looked into box n. */
  readonly looked: readonly [number, number];
  /** 0 = running, 1 = host, 2 = guest, 3 = draw. */
  readonly winner: 0 | 1 | 2 | 3;
  readonly rng: number;
};

export type HideView = {
  readonly isMyTurn: boolean;
  readonly open: readonly number[];
  readonly mine: Hidden | null;
};

const ALL = (1 << BOXES) - 1;

export const hide = (a: number, b: number): Hidden => Array.from({ length: BOXES }, (_, i) => (i === a || i === b ? 1 : 0));

export const catRules: SecretRules<Hidden> = {
  maxBytes: BOXES,
  isLegal: (p) => p.reduce((n, x) => n + x, 0) === 2,
  encode: (p, out) => {
    out.set(p);
    return p.length;
  },
  decode: (b) => (b.length === BOXES && b.every((x) => x <= 1) ? Array.from(b) : null),
  answer: (p, question, prior) => {
    if (p[question - 1] !== 1) return Answer.NO;
    return prior.some((e) => p[e.question - 1] === 1) ? Answer.LAST : Answer.CAT;
  },
};

/** `secret` replaces parts of the honest rules: how a cheater's build differs. */
export const hideAndSeek = (o: { secret?: Partial<SecretRules<Hidden>>; id?: number; anyTurn?: boolean; maxGameBytes?: number } = {}) =>
  privateGame<Game, HideView, { box: number }, Hidden>({
    id: o.id ?? 0xe2,
    version: 1,
    name: 'hide and seek',
    maxGameBytes: o.maxGameBytes ?? 8,
    maxQuestions: 2 * BOXES,
    init: (seed) => {
      const rng = xorshift32(seed);
      return { turn: (rng & 1) as PlayerIndex, looked: [0, 0], winner: 0, rng };
    },
    canAsk: (g, player, q) => (o.anyTurn === true || player === g.turn) && q <= BOXES && (g.looked[player] & (1 << (q - 1))) === 0,
    answered: (g, e) => {
      const looked: [number, number] = [g.looked[0], g.looked[1]];
      looked[e.asker] |= 1 << (e.question - 1);
      const found = e.answer === Answer.LAST;
      const winner = found ? ((e.asker + 1) as 1 | 2) : looked[0] === ALL && looked[1] === ALL ? 3 : 0;
      return { turn: (1 - e.asker) as PlayerIndex, looked, winner, rng: g.rng };
    },
    isTerminal: (g) => g.winner !== 0,
    result: (g) => (g.winner === 0 ? null : g.winner === 3 ? { kind: 'draw' } : { kind: 'win', player: (g.winner - 1) as PlayerIndex }),
    serialize: (g, out) => {
      out.set([g.turn, g.looked[0], g.looked[1], g.winner, g.rng >>> 24, (g.rng >>> 16) & 0xff, (g.rng >>> 8) & 0xff, g.rng & 0xff]);
      return 8;
    },
    encodeQuestion: (i) => i.box + 1,
    view: (s, viewer, own) => ({
      isMyTurn: own !== null && s.pending === null && s.game.winner === 0 && s.game.turn === viewer,
      open: Array.from({ length: BOXES }, (_, i) => i).filter((i) => (s.game.looked[viewer] & (1 << i)) === 0),
      mine: own,
    }),
    secret: { ...catRules, ...o.secret },
  });
