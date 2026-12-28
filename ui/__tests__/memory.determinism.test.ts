import { describe, expect, it } from 'vitest';

import { matchPair } from '../../framework/__tests__/matchHarness';
import { MessageCodec } from '../../framework/match/messages';
import { compareReplays, replay } from '../../framework/sim/replay';
import { memoryBot } from '../../games/memory/bot';
import { memory4, memory6, SHOW_TICKS } from '../../games/memory/memory';
import { linkOptions, type LinkOptions } from '../../transport/fake/profiles';

const LINKS: [string, LinkOptions][] = [
  ['good', linkOptions('good')],
  ['typical', linkOptions('typical')],
  ['bad', linkOptions('bad')],
  // The preset keeps the order, as RFCOMM does.
  ['bad + reorder', linkOptions('bad', { reorder: true })],
];
const TICK_MS = 1000 / 60;

/** Two phones with a bot on each. */
function phones(game: typeof memory4, seed: number, options: Partial<LinkOptions>) {
  const m = matchPair({ host: game, options, seed });
  const both = [m.host, m.guest] as const;
  const bots = [memoryBot(seed), memoryBot(seed + 100)];
  const play = () =>
    both.forEach((c, i) => {
      const { phase, view, awaitingHost } = c.snapshot();
      if (phase.kind !== 'playing' || view === null) return;
      bots[i]!.watch(view);
      if (view.isMyTurn && !awaitingHost) c.submit({ cell: bots[i]!.choose(view) });
    });
  const all = (kind: string) => () => both.every((c) => c.snapshot().phase.kind === kind);
  return { ...m, both, play, playing: () => m.runUntil(all('playing'), 5000), over: (each = play) => m.runUntil(all('round_over'), 600_000, each) };
}

describe.each([['4×4', memory4], ['6×6', memory6]] as const)('card match %s over a link', (_, game) => {
  it.each(LINKS)('%s: both phones deal the same cards and agree on every round, and the recorded log replays to the same state', (__, options) => {
    const deals = new Set<string>();
    for (const seed of [1, 2]) {
      const m = phones(game, seed, options);
      expect(m.playing()).toBe(true);
      for (let round = 0; round < 2; round++) {
        const deck = m.host.current()!.deck;
        expect(m.guest.current()!.deck).toEqual(deck);
        deals.add(deck.join());

        // Both agree whenever they have seen the same moves and are past the same deadline, not only at the end.
        let compared = 0;
        const each = () => {
          m.play();
          const [h, g] = [m.host.current()!, m.guest.current()!];
          if (m.host.commitLog().length !== m.guest.commitLog().length || h.phase !== g.phase) return;
          if (m.host.stateHash() !== m.guest.stateHash()) expect(g).toEqual(h);
          compared++;
        };
        expect(m.over(each), `seed ${seed} round ${round}`).toBe(true);
        expect(compared).toBeGreaterThan(100);

        const log = m.host.commitLog();
        expect(m.guest.commitLog()).toEqual(log);
        expect(m.guest.stateHash()).toBe(m.host.stateHash());
        expect(m.guest.snapshot().phase).toMatchObject({ result: game.result(m.host.current()!) });
        const ticks = log.at(-1)!.tick + 1;
        expect(compareReplays(game, m.host.roundSeed(), log, ticks).divergedAt).toBeNull();
        expect(replay(game, m.host.roundSeed(), log, ticks)).toBe(m.host.stateHash());

        for (const c of m.both) c.requestRematch();
        expect(m.playing()).toBe(true);
      }
      expect(m.hostSession.failure()).toBeNull();
      expect(m.guestSession.failure()).toBeNull();
    }
    expect(deals.size).toBe(4);
  });
});

describe('a miss over a link', () => {
  /** The first player has just turned two cards that do not match, and both phones know. */
  function missed(options: Partial<LinkOptions>) {
    const m = phones(memory4, 5, options);
    m.playing();
    const [me, friend] = m.host.snapshot().view!.isMyTurn ? [m.host, m.guest] : [m.guest, m.host];
    const { deck } = m.host.current()!;
    const wrong = deck.findIndex((f) => f !== deck[0]);
    expect(me.submit({ cell: 0 })).toBe(true);
    m.runUntil(() => !me.snapshot().awaitingHost, 5000);
    expect(me.submit({ cell: wrong })).toBe(true);
    expect(m.runUntil(() => m.both.every((c) => c.current()!.phase === 'showing'), 5000)).toBe(true);
    return { ...m, me, friend, wrong };
  }

  it.each(LINKS)('%s: nobody can tap until the cards are back, then it is the friend’s turn on both phones', (_, options) => {
    const { host, guest, both, guestSession, me, friend, wrong, runUntil } = missed(options);
    const moves = host.commitLog().length;
    expect(guest.current()!.hideAt).toBe(host.current()!.hideAt);
    const codec = new MessageCodec();
    let sent = 0;
    const hidden = runUntil(() => both.every((c) => c.current()!.phase !== 'showing'), 5000, () => {
      for (const c of both) if (c.current()!.phase === 'showing') for (const cell of [0, wrong, 5]) expect(c.submit({ cell })).toBe(false);
      // A guest that does not keep to it gets nowhere either. Early enough to arrive in time.
      if (sent < 5 && host.current()!.phase === 'showing' && guestSession.pendingReliable() < 5) {
        guestSession.sendReliable(codec.moveReq(0, 6));
        sent++;
      }
    });
    expect(hidden).toBe(true);
    expect(sent).toBe(5);
    expect(host.commitLog()).toHaveLength(moves);
    expect(me.snapshot().view).toMatchObject({ isMyTurn: false, showing: false });
    expect(friend.snapshot().view).toMatchObject({ isMyTurn: true, showing: false });
    expect(guest.stateHash()).toBe(host.stateHash());
  });

  it('both phones show it for about as long as the rules say', () => {
    const { both, sched, run } = missed(linkOptions('typical'));
    const from = sched.now();
    const until = [0, 0];
    run(3000, () => both.forEach((c, i) => { if (c.current()!.phase === 'showing') until[i] = sched.now(); }));
    for (const t of until) expect(Math.abs(t - from - SHOW_TICKS * TICK_MS)).toBeLessThan(200);
  });
});
