import { describe, expect, it } from 'vitest';

import { matchPair, type MatchPairOpts, type Tamper } from '../../framework/__tests__/matchHarness';
import type { CheatReason, PlayerIndex, SecretRules } from '../../framework/gameModule';
import type { MatchController } from '../../framework/match/matchController';
import { MsgType } from '../../framework/match/messages';
import { compareReplays, replay } from '../../framework/sim/replay';
import { faceBot, randomFace } from '../../games/findface/bot';
import { CAST, QUESTIONS } from '../../games/findface/cast';
import { findface, type FaceIntent, type FaceView } from '../../games/findface/findface';
import { linkOptions, type LinkOptions } from '../../transport/fake/profiles';

type State = ReturnType<typeof findface.init>;
type Ctl = MatchController<State, FaceView, FaceIntent, number>;
type Opts = Partial<MatchPairOpts<State, FaceView, FaceIntent>>;

const LINKS: [string, LinkOptions][] = [
  ['good', linkOptions('good')],
  ['typical', linkOptions('typical')],
  ['bad', linkOptions('bad')],
  // The preset keeps the order, as RFCOMM does.
  ['bad + reorder', linkOptions('bad', { reorder: true })],
];

/** Two phones with a bot on each. `faces` replaces the random characters, `moves` the bots. */
function phones(o: Opts, faces?: readonly [number, number], moves?: (me: PlayerIndex, view: FaceView) => FaceIntent) {
  const m = matchPair({ ...o, host: o.host ?? findface });
  const both = [m.host, m.guest] as unknown as readonly [Ctl, Ctl];
  let next = 100 * (o.seed ?? 1);
  const bots = both.map(() => faceBot(++next));
  const play = () =>
    both.forEach((c, i) => {
      const s = c.snapshot();
      if (s.phase.kind !== 'playing' || s.secret === null) return;
      if (s.secret.mine === null) c.commitSecret(faces?.[i] ?? randomFace(++next));
      else if (s.secret.stage === 'play' && s.view!.isMyTurn && !s.view!.open && !s.awaitingHost) {
        c.submit(moves?.(i as PlayerIndex, s.view!) ?? bots[i]!(s.view!));
      }
    });
  const all = (phase: string) => () => both.every((c) => c.snapshot().phase.kind === phase);
  return { ...m, both, playing: () => m.runUntil(all('playing'), 5000), over: () => m.runUntil(all('round_over'), 300_000, play), play };
}

describe('find the face over a link', () => {
  it.each(LINKS)('%s: both phones agree on every round, and the recorded log replays to the same state', (_, options) => {
    for (const seed of [1, 2, 3]) {
      const m = phones({ options, seed });
      for (let round = 0; round < 3; round++) {
        expect(m.over(), `seed ${seed} round ${round}`).toBe(true);
        const [h, g] = m.both.map((c) => c.snapshot());
        if (h!.phase.kind !== 'round_over') throw new Error('unreachable');
        expect(h!.phase.result.kind).toBe('win'); // nobody cheats here
        expect(g!.phase).toMatchObject({ result: h!.phase.result });

        const log = m.both[0].commitLog();
        expect(m.both[1].commitLog()).toEqual(log);
        expect(m.both[1].stateHash()).toBe(m.both[0].stateHash());
        const ticks = log.at(-1)!.tick + 1;
        const roundSeed = m.both[0].roundSeed();
        expect(compareReplays(findface, roundSeed, log, ticks).divergedAt).toBeNull();
        expect(replay(findface, roundSeed, log, ticks)).toBe(m.both[0].stateHash());

        // Each now sees whom the friend had picked.
        expect(h!.secret!.theirs).toBe(g!.view!.own);
        expect(g!.secret!.theirs).toBe(h!.view!.own);
        for (const c of m.both) c.requestRematch();
        expect(m.playing()).toBe(true);
      }
    }
  });
});

describe('find the face: cheats are caught at the reveal', () => {
  const cheating = (secret: Partial<SecretRules<number>>): typeof findface => ({ ...findface, secret: { ...findface.secret, ...secret } });
  const truth = findface.secret.answer;
  const FACES = [5, 9] as const;

  type Case = { opts: Opts; faces?: [number, number]; moves?: (me: PlayerIndex, view: FaceView) => FaceIntent };
  function caught(cheat: PlayerIndex, { opts, faces = [...FACES], moves }: Case, reason: CheatReason) {
    const m = phones({ options: 'typical', ...opts }, faces, moves);
    const honest = m.both[cheat === 0 ? 1 : 0];
    expect(m.runUntil(() => honest.snapshot().phase.kind === 'round_over', 300_000, m.play)).toBe(true);
    expect(honest.snapshot().phase).toMatchObject({ result: { kind: 'cheated', player: cheat, reason } });
    expect(honest.snapshot().score).toEqual(cheat === 0 ? [0, 1] : [1, 0]);
  }
  /** The cheat's own build differs; the honest phone runs the real game. */
  const build = (cheat: PlayerIndex, secret: Partial<SecretRules<number>>): Opts =>
    cheat === 0 ? { host: cheating(secret), guest: findface } : { host: findface, guest: cheating(secret) };

  it.each([0, 1] as const)('phone %i lies in answer to every question', (cheat) => {
    caught(cheat, { opts: build(cheat, { answer: (c, q, prior) => (q <= QUESTIONS.length ? 1 - truth(c, q, prior) : truth(c, q, prior)) }) }, 'answer');
  });

  it.each([0, 1] as const)('phone %i lies in answer to a single question', (cheat) => {
    // Everybody asks everything here, so the lie is told once, early on.
    const moves = (_: PlayerIndex, v: FaceView): FaceIntent =>
      v.asked.length < QUESTIONS.length ? { kind: 'ask', question: v.asked.length } : { kind: 'guess', character: 0 };
    caught(cheat, { opts: build(cheat, { answer: (c, q, prior) => (q === 3 ? 1 - truth(c, q, prior) : truth(c, q, prior)) }), moves }, 'answer');
  });

  it.each([0, 1] as const)('phone %i says no to the right guess', (cheat) => {
    const moves = (me: PlayerIndex, v: FaceView): FaceIntent =>
      me === cheat ? { kind: 'ask', question: v.asked.length } : { kind: 'guess', character: FACES[cheat] };
    caught(cheat, { opts: build(cheat, { answer: (c, q, prior) => (q > 100 ? 0 : truth(c, q, prior)) }), moves }, 'answer');
  });

  it.each([0, 1] as const)('phone %i switches to another character as the questions narrow in', (cheat) => {
    // It commits to one, but answers for the other from its second answer on.
    const other = CAST.characters.length - 1;
    caught(cheat, { opts: build(cheat, { answer: (c, q, prior) => truth(prior.length > 0 ? other : c, q, prior) }) }, 'answer');
  });

  it.each([0, 1] as const)('phone %i shows another character at the end than it began with', (cheat) => {
    const swap: Tamper = (b) => {
      if (b[0] === MsgType.REVEAL) b[b.length - 1]! ^= 1;
      return b;
    };
    caught(cheat, { opts: cheat === 0 ? { hostSends: swap } : { guestSends: swap } }, 'commitment');
  });

  it.each([0, 1] as const)('phone %i has picked somebody who is not in the cast', (cheat) => {
    const faces: [number, number] = [...FACES];
    faces[cheat] = 200;
    const stranger = { isLegal: () => true, decode: (b: Uint8Array) => b[0]!, answer: () => 0 };
    caught(cheat, { opts: build(cheat, stranger), faces }, 'illegal');
  });
});
