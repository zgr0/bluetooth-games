import type { GameResult, Inputs, PlayerIndex, PrivateGameModule, QaEntry, QaState, SecretRules } from '../gameModule';
import { MAX_SECRET_BYTES } from '../gameModule';
import { putU16, putU32 } from '../match/bytes';

/**
 * Input codes of a private game. The ranges are apart, so that a question still
 * on its way when the friend's arrives cannot be taken for the answer to it.
 */
export const MAX_QUESTION = 0x7fff;
export const MAX_ANSWER = 0x7fff;
const ANSWER_FLAG = 0x8000;

export function answerInput(answer: number): number {
  return ANSWER_FLAG | (answer & MAX_ANSWER);
}

/** What both phones know: the game's own part, and the framework's. */
export type PrivateState<G> = QaState & { readonly game: G };

/**
 * The rules of a private game, as pure functions over its shared part G. They see
 * questions and answers, never a secret. Randomness as in GameModule: a
 * xorshift32 state inside G.
 */
export type PrivateRules<G, V, I, P> = {
  readonly id: number;
  readonly version: number;
  readonly name: string;
  /** Upper bound of `serialize` output. */
  readonly maxGameBytes: number;
  /** The game must be over after this many answers: no more questions are accepted. u16. */
  readonly maxQuestions: number;

  /** `seed` is never 0. */
  init(seed: number): G;
  /** Whether `player` may ask this now. Never called while a question is open or the game is over. */
  canAsk(game: Readonly<G>, player: PlayerIndex, question: number): boolean;
  /** The game after this answer. `entry.answer` may be a lie, and any value 0..0x7fff. */
  answered(game: Readonly<G>, entry: QaEntry): G;
  isTerminal(game: Readonly<G>): boolean;
  result(game: Readonly<G>): GameResult | null;
  /** Canonical bytes of the whole of G. */
  serialize(game: Readonly<G>, out: Uint8Array): number;

  /** Map a UI intent to a question, 1..MAX_QUESTION; 0 if it is not one. */
  encodeQuestion(intent: I): number;
  view(state: Readonly<PrivateState<G>>, viewer: PlayerIndex, own: Readonly<P> | null): V;
  readonly secret: SecretRules<P>;
};

/** pending asker u8 · pending question u16 · entry count u16 */
const HEAD_BYTES = 5;
/** tick u32 · asker u8 · question u16 · answer u16 */
const ENTRY_BYTES = 9;
const NOBODY = 0xff;

const EMPTY_LOG: readonly QaEntry[] = Object.freeze([]);

/**
 * A PrivateGameModule from the rules of a game. The question log is kept, hashed
 * and frozen here, so a game cannot forget to do it.
 */
export function privateGame<G, V, I, P>(rules: PrivateRules<G, V, I, P>): PrivateGameModule<PrivateState<G>, V, I, P> {
  const { secret } = rules;
  if (secret.maxBytes < 1 || secret.maxBytes > MAX_SECRET_BYTES) throw new RangeError(`secret.maxBytes must be 1..${MAX_SECRET_BYTES}`);
  if (rules.maxQuestions < 1 || rules.maxQuestions > 0xffff) throw new RangeError('maxQuestions must be a u16, at least 1');
  type S = PrivateState<G>;

  function step(s: Readonly<S>, inputs: Readonly<Inputs>, tick: number): S {
    if (rules.isTerminal(s.game)) return s;
    if (s.pending !== null) {
      const { asker, question } = s.pending;
      const input = inputs[1 - asker]!;
      if (input < ANSWER_FLAG) return s;
      const entry: QaEntry = Object.freeze({ tick, asker, question, answer: input & MAX_ANSWER });
      return { game: rules.answered(s.game, entry), pending: null, log: Object.freeze([...s.log, entry]) };
    }
    // Every idle tick comes here, and the loop below allocates.
    if (inputs[0] === 0 && inputs[1] === 0) return s;
    if (s.log.length >= rules.maxQuestions) return s;
    for (const asker of [0, 1] as const) {
      const question = inputs[asker]!;
      if (question >= 1 && question <= MAX_QUESTION && rules.canAsk(s.game, asker, question)) {
        return { game: s.game, pending: Object.freeze({ asker, question }), log: s.log };
      }
    }
    return s;
  }

  function serialize(s: Readonly<S>, out: Uint8Array): number {
    out[0] = s.pending?.asker ?? NOBODY;
    putU16(out, 1, s.pending?.question ?? 0);
    putU16(out, 3, s.log.length);
    let n = HEAD_BYTES;
    for (const e of s.log) {
      putU32(out, n, e.tick);
      out[n + 4] = e.asker;
      putU16(out, n + 5, e.question);
      putU16(out, n + 7, e.answer);
      n += ENTRY_BYTES;
    }
    const size = rules.serialize(s.game, out.subarray(n));
    // What does not fit is dropped without an error, and so would not be hashed.
    if (size > rules.maxGameBytes) throw new RangeError(`${rules.name}: maxGameBytes is too small`);
    return n + size;
  }

  return {
    id: rules.id,
    version: rules.version,
    name: rules.name,
    maxStateBytes: HEAD_BYTES + ENTRY_BYTES * rules.maxQuestions + rules.maxGameBytes,
    init: (seed) => ({ game: rules.init(seed), pending: null, log: EMPTY_LOG }),
    step,
    isTerminal: (s) => rules.isTerminal(s.game),
    result: (s) => rules.result(s.game),
    serialize,
    encodeInput: (intent) => {
      const q = rules.encodeQuestion(intent);
      return q >= 1 && q <= MAX_QUESTION ? q : 0;
    },
    render: { view: (s, viewer, own) => rules.view(s, viewer, own ?? null) },
    secret,
  };
}
