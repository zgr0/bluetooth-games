import { describe, expect, it } from 'vitest';

import { matchPair, type MatchPairOpts, type Tamper } from '../../framework/__tests__/matchHarness';
import type { CheatReason, PlayerIndex, SecretRules } from '../../framework/gameModule';
import type { MatchController } from '../../framework/match/matchController';
import { MsgType } from '../../framework/match/messages';
import { compareReplays, replay } from '../../framework/sim/replay';
import { seaBot } from '../../games/seabattle/bot';
import { randomFleet, type Fleet } from '../../games/seabattle/fleet';
import { Answer, seabattle, type SeaIntent, type SeaView } from '../../games/seabattle/seabattle';
import { linkOptions, type LinkOptions } from '../../transport/fake/profiles';

type State = ReturnType<typeof seabattle.init>;
type Ctl = MatchController<State, SeaView, SeaIntent, Fleet>;
type Opts = Partial<MatchPairOpts<State, SeaView, SeaIntent>>;

const LINKS: [string, LinkOptions][] = [
  ['good', linkOptions('good')],
  ['typical', linkOptions('typical')],
  ['bad', linkOptions('bad')],
  // The preset keeps the order, as RFCOMM does.
  ['bad + reorder', linkOptions('bad', { reorder: true })],
];

/** Two phones with a bot on each. `fleets` replaces the random ones of the first round. */
function phones(o: Opts, fleets?: readonly [Fleet, Fleet]) {
  const m = matchPair({ ...o, host: o.host ?? seabattle });
  const both = [m.host, m.guest] as unknown as readonly [Ctl, Ctl];
  let next = 100 * (o.seed ?? 1);
  const bots = both.map(() => seaBot(++next));
  const play = () =>
    both.forEach((c, i) => {
      const s = c.snapshot();
      if (s.phase.kind !== 'playing' || s.secret === null) return;
      if (s.secret.mine === null) c.commitSecret(fleets?.[i] ?? randomFleet(++next));
      else if (s.secret.stage === 'play' && s.view!.isMyTurn && s.view!.open < 0 && !s.awaitingHost) c.submit({ cell: bots[i]!(s.view!) });
    });
  const all = (phase: string) => () => both.every((c) => c.snapshot().phase.kind === phase);
  return { ...m, both, playing: () => m.runUntil(all('playing'), 5000), over: () => m.runUntil(all('round_over'), 300_000, play), play };
}

describe('sea battle over a link', () => {
  it.each(LINKS)('%s: both phones agree on every round, and the recorded log replays to the same state', (_, options) => {
    for (const seed of [1, 2]) {
      const m = phones({ options, seed });
      for (let round = 0; round < 2; round++) {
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
        expect(compareReplays(seabattle, roundSeed, log, ticks).divergedAt).toBeNull();
        expect(replay(seabattle, roundSeed, log, ticks)).toBe(m.both[0].stateHash());

        // Each now sees the friend's real fleet.
        expect(h!.secret!.theirs).toEqual(g!.view!.fleet);
        expect(g!.secret!.theirs).toEqual(h!.view!.fleet);
        for (const c of m.both) c.requestRematch();
        expect(m.playing()).toBe(true);
      }
    }
  });
});

describe('sea battle: cheats are caught at the reveal', () => {
  const cheating = (secret: Partial<SecretRules<Fleet>>): typeof seabattle => ({ ...seabattle, secret: { ...seabattle.secret, ...secret } });
  const truth = seabattle.secret.answer;

  function caught(cheat: PlayerIndex, o: Opts, reason: CheatReason, fleet?: Fleet) {
    const fleets = [randomFleet(1), randomFleet(2)] as [Fleet, Fleet];
    if (fleet) fleets[cheat] = fleet;
    const m = phones({ options: 'typical', ...o }, fleets);
    const honest = m.both[cheat === 0 ? 1 : 0];
    expect(m.runUntil(() => honest.snapshot().phase.kind === 'round_over', 300_000, m.play)).toBe(true);
    expect(honest.snapshot().phase).toMatchObject({ result: { kind: 'cheated', player: cheat, reason } });
    expect(honest.snapshot().score).toEqual(cheat === 0 ? [0, 1] : [1, 0]);
  }
  /** The cheat's own build differs; the honest phone runs the real game. */
  const build = (cheat: PlayerIndex, secret: Partial<SecretRules<Fleet>>): Opts =>
    cheat === 0 ? { host: cheating(secret), guest: seabattle } : { host: seabattle, guest: cheating(secret) };

  it.each([0, 1] as const)('phone %i denies its hits', (cheat) => {
    caught(cheat, build(cheat, { answer: () => Answer.MISS }), 'answer');
  });

  it.each([0, 1] as const)('phone %i never says that a ship is sunk', (cheat) => {
    caught(cheat, build(cheat, { answer: (f, q, prior) => Math.min(truth(f, q, prior), Answer.HIT) }), 'answer');
  });

  it.each([0, 1] as const)('phone %i has ships that touch', (cheat) => {
    const huddled: Fleet = [0, 10, 20, 30, 40].map((cell) => ({ cell, down: false }));
    caught(cheat, build(cheat, { isLegal: () => true }), 'illegal', huddled);
  });

  it.each([0, 1] as const)('phone %i shows another fleet at the end than it began with', (cheat) => {
    const swap: Tamper = (b) => {
      if (b[0] === MsgType.REVEAL) b[b.length - 1]! ^= 1;
      return b;
    };
    caught(cheat, cheat === 0 ? { hostSends: swap } : { guestSends: swap }, 'commitment');
  });
});
