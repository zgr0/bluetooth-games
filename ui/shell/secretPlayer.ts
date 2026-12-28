import type { MatchController } from '../../framework/match/matchController';

/** How the simulated friend plays a game with secrets. */
export type SecretPlay<V, I, P> = {
  /** Another secret for every round, counted from 1. */
  hide(round: number): P;
  move(view: V): I;
  /** Whether it still waits for the answer to its last question. */
  isOpen(view: V): boolean;
  readonly hideTicks: number;
  readonly thinkTicks: number;
};

/** The simulated friend at any game with secrets: hides something in every round, then asks. Call it once per tick. */
export function secretPlayer<V extends { readonly isMyTurn: boolean }, I, P>(
  player: MatchController<any, V, I, P>,
  { hide, move, isOpen, hideTicks, thinkTicks }: SecretPlay<V, I, P>
): (tick: number) => void {
  let rounds = 0;
  let wants: 'hide' | 'move' | null = null;
  let since = 0;
  return (tick) => {
    const { phase, secret, view, awaitingHost } = player.snapshot();
    let now: typeof wants = null;
    if (phase.kind === 'playing' && secret !== null && view !== null) {
      if (secret.mine === null) now = 'hide';
      else if (secret.stage === 'play' && view.isMyTurn && !isOpen(view) && !awaitingHost) now = 'move';
    }
    if (now !== wants) {
      wants = now;
      since = tick;
    }
    if (wants === null || tick - since < (wants === 'hide' ? hideTicks : thinkTicks)) return;
    if (wants === 'hide') player.commitSecret(hide(++rounds));
    else player.submit(move(view!));
    // As long again before the next move, also after an answer that is confirmed at once.
    wants = null;
  };
}
