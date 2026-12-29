import { expect } from 'vitest';

import { matchPair } from '../../framework/__tests__/matchHarness';
import { replay } from '../../framework/sim/replay';
import { chessBot } from '../../games/chess/bot';
import { chess, chess10 } from '../../games/chess/chess';
import { linkOptions, type LinkOptions } from '../../transport/fake/profiles';
import { ChessClock } from '../shell/chessClock';

export const LINKS: [string, LinkOptions][] = [
  ['good', linkOptions('good')],
  ['typical', linkOptions('typical')],
  ['bad', linkOptions('bad')],
  // The preset keeps the order, as RFCOMM does.
  ['bad + reorder', linkOptions('bad', { reorder: true })],
];
/** Two phones, with a bot and a chess clock on each. */
export function phones(game: typeof chess, seed: number, options: Partial<LinkOptions>) {
  const m = matchPair({ host: game, options, seed });
  const both = [m.host, m.guest] as const;
  const bots = [chessBot(seed), chessBot(seed + 100)];
  const clocks = both.map((c) => new ChessClock(c));
  const tick = () => {
    if (game === chess10) for (const c of clocks) c.tick();
  };
  const play = () => {
    tick();
    both.forEach((c, i) => {
      const { phase, view, awaitingHost } = c.snapshot();
      if (phase.kind !== 'playing' || view === null || awaitingHost) return;
      const intent = bots[i]!(view);
      // Nobody agrees to a draw, for a long match.
      if (intent !== null) c.submit(view.offer === 'theirs' ? { kind: 'decline' } : intent);
    });
  };
  const all = (kind: string) => () => both.every((c) => c.snapshot().phase.kind === kind);
  /** The two agree on everything, and the recorded log leads there again. */
  const agree = () => {
    const log = m.host.commitLog();
    expect(m.guest.commitLog()).toEqual(log);
    expect(m.guest.current()).toEqual(m.host.current());
    expect(m.guest.stateHash()).toBe(m.host.stateHash());
    const result = game.result(m.host.current()!);
    for (const c of both) expect(c.snapshot().phase).toMatchObject({ kind: 'round_over', result });
    const ticks = log.at(-1)!.tick + 1;
    expect(replay(game, m.host.roundSeed(), log, ticks)).toBe(m.host.stateHash());
    expect(m.hostSession.failure()).toBeNull();
    expect(m.guestSession.failure()).toBeNull();
    return { log, ticks };
  };
  const over = (each = play, ms = 1_200_000) => m.runUntil(all('round_over'), ms, each);
  return { ...m, both, clocks, tick, play, agree, over, playing: () => m.runUntil(all('playing'), 5000) };
}

/** A round in which this player is White. */
export function whiteIs(player: 0 | 1, game: typeof chess, options: Partial<LinkOptions>) {
  for (let seed = 1; ; seed++) {
    const m = phones(game, seed, options);
    expect(m.playing()).toBe(true);
    if (m.host.current()!.white === player) return m;
  }
}

