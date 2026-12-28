import type { MatchController } from '../match/matchController';
import { xorshift32 } from '../sim/xorshift32';
import { hide, hideAndSeek, type Hidden, type HideView } from './hideAndSeek';
import { matchPair, type MatchPairOpts } from './matchHarness';

type Game = ReturnType<typeof hideAndSeek>;
type State = ReturnType<Game['init']>;
export type Ctl = MatchController<State, HideView, { box: number }, Hidden>;

export type PrivatePairOpts = Partial<MatchPairOpts<State, HideView, { box: number }>>;

export function privatePair(o: PrivatePairOpts = {}) {
  const m = matchPair({ ...o, host: o.host ?? hideAndSeek() });
  const host = m.host as unknown as Ctl;
  const guest = m.guest as unknown as Ctl;
  const both = [host, guest] as const;
  const all = (phase: string) => () => both.every((c) => c.snapshot().phase.kind === phase);
  return {
    ...m, host, guest, both,
    playing: (ms = 5000) => m.runUntil(all('playing'), ms),
    over: (ms = 60_000, each?: () => void) => m.runUntil(all('round_over'), ms, each),
    stages: () => both.map((c) => c.snapshot().secret?.stage ?? null),
  };
}

/** Two players who hide their cats, then look into boxes at random. */
export function players(both: readonly [Ctl, Ctl], seed: number) {
  let r = seed;
  const rnd = (n: number) => (r = xorshift32(r)) % n;
  return () => {
    for (const c of both) {
      const s = c.snapshot();
      if (s.phase.kind !== 'playing' || s.secret === null) continue;
      if (s.secret.mine === null) c.commitSecret(hide(rnd(4), 4 + rnd(4)));
      else if (s.view?.isMyTurn && !s.awaitingHost) c.submit({ box: s.view.open[rnd(s.view.open.length)]! });
    }
  };
}
